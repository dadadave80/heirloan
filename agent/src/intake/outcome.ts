import {
  createPublicClient,
  decodeEventLog,
  encodeEventTopics,
  http,
  type Address,
  type Hex,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { deployment, heirloanAbi } from "../../../web/generated/heirloan";
import type { JournalRecord } from "../journal";
import { json } from "./payments";
import type { Env } from "./live";
import type { Row } from "./store";

type Stage = "active" | "repaid" | "defaulted";
type Loan = {
  borrower: Address;
  principal: bigint;
  protocolPremium: bigint;
  delegationPremium: bigint;
  due: bigint;
};
type Log = {
  address: string;
  topics: readonly unknown[];
  data: Hex;
  timestamp: string;
};
const eventNames = {
  active: "Borrowed",
  repaid: "Repaid",
  defaulted: "Defaulted",
} as const;
const mirror = "https://testnet.mirrornode.hedera.com";
export class OutcomeMismatch extends Error {}
function check(value: unknown): asserts value {
  if (!value) throw new OutcomeMismatch("Loan outcome evidence mismatch");
}

export function outcomeRecord(
  applicationId: string,
  stage: Stage,
  loanId: bigint,
  offerId: bigint,
  loan: Loan,
  log: Log,
): JournalRecord {
  check(
    deployment?.diamond.toLowerCase() ===
      "0xe0b2b709b8a2f796d765b83efd4659443e0afb19" &&
      log.address.toLowerCase() === deployment.diamond.toLowerCase() &&
      /^\d{10}\.\d{9}$/.test(log.timestamp),
  );
  check(
    Array.isArray(log.topics) &&
      log.topics.length >= 3 &&
      log.topics.every(
        (t) => typeof t === "string" && /^0x[0-9a-f]{64}$/i.test(t),
      ),
  );
  const event = decodeEventLog({
    abi: heirloanAbi,
    topics: log.topics as [Hex, ...Hex[]],
    data: log.data,
  });
  check(
    event.eventName === "Borrowed" ||
      event.eventName === "Defaulted" ||
      event.eventName === "Repaid",
  );
  check(
    event.eventName === eventNames[stage] &&
      event.args.loanId === loanId &&
      event.args.borrower === loan.borrower &&
      event.args.principal === loan.principal,
  );
  if (event.eventName !== "Defaulted")
    check(
      event.args.protocolPremium === loan.protocolPremium &&
        event.args.delegationPremium === loan.delegationPremium,
    );
  if (event.eventName === "Borrowed")
    check(event.args.offerId === offerId && event.args.due === loan.due);
  return {
    v: 1,
    id: applicationId + ":" + stage,
    type: "outcome",
    applicationId,
    loanId: String(loanId),
    body: {
      diamond: "0.0.11737004",
      state: stage,
      principalBaseUnits: String(loan.principal),
      due: String(loan.due),
      ...(event.eventName === "Repaid"
        ? { earnedCreditBaseUnits: String(event.args.earnedAdded) }
        : {}),
      settlementReceipt: log.timestamp,
    },
  };
}

export type Watch = {
  offerId: string;
  activePublished?: boolean;
  from?: number;
  record?: JournalRecord;
};
export async function observe(
  row: Row,
  state: Watch,
  env: Env,
): Promise<{ state: Watch; next: number | null }> {
  const a = row.application;
  check(
    deployment &&
      row.status === "decided" &&
      row.decision?.action === "lend" &&
      row.decision.applicationId === a.id &&
      /^[1-9]\d*$/.test(state.offerId),
  );
  const rpc = createPublicClient({
    chain: hederaTestnet,
    transport: http(env.HEDERA_RPC_URL || "https://testnet.hashio.io/api"),
  });
  const {
    blocks: [block],
  } = await json<{ blocks: { number: number; timestamp: { to: string } }[] }>(
    mirror + "/api/v1/blocks?limit=1&order=desc",
  );
  check(
    block &&
      Number.isSafeInteger(block.number) &&
      /^\d{10}\.\d{9}$/.test(block.timestamp.to) &&
      (await rpc.getChainId()) === 296,
  );
  const contract = {
    abi: heirloanAbi,
    address: deployment.diamond,
    blockNumber: BigInt(block.number),
  } as const;
  const offerId = BigInt(state.offerId),
    offer = await rpc.readContract({
      ...contract,
      functionName: "offerTerms",
      args: [offerId],
    });
  check(
    offer.applicationId === a.id &&
      offer.borrower.toLowerCase() === a.account.toLowerCase() &&
      offer.sponsor.toLowerCase() === env.SPONSOR_ADDRESS.toLowerCase() &&
      offer.principal === BigInt(a.principal) &&
      offer.interest === BigInt(row.decision.interest) &&
      offer.term === BigInt(a.termSeconds),
  );
  const tip = Number(block.timestamp.to.split(".")[0]);
  if (!offer.loanId)
    return {
      state,
      next: tip >= Number(offer.expiresAt) ? null : Date.now() + 60_000,
    };
  const loan = await rpc.readContract({
    ...contract,
    functionName: "loan",
    args: [offer.loanId],
  });
  check(
    loan.borrower === offer.borrower &&
      loan.sponsor === offer.sponsor &&
      loan.principal === offer.principal &&
      loan.protocolPremium + loan.delegationPremium === offer.interest,
  );
  if (state.activePublished && loan.status === 1)
    return {
      state,
      next: Date.now() + (tip <= Number(loan.due) ? 60_000 : 900_000),
    };
  const stage = !state.activePublished
    ? "active"
    : loan.status === 2
      ? "repaid"
      : loan.status === 3
        ? "defaulted"
        : undefined;
  check(stage);
  const from = state.from ?? Number(loan.due - offer.term),
    to = Math.min(from + 86400 - 1, tip);
  check(from <= to);
  const topics = encodeEventTopics({
    abi: heirloanAbi,
    eventName: eventNames[stage],
    args: { loanId: offer.loanId, borrower: loan.borrower },
  });
  const url = new URL(
    "/api/v1/contracts/" + deployment.diamond.toLowerCase() + "/results/logs",
    mirror,
  );
  for (const [i, t] of topics.entries())
    if (typeof t === "string") url.searchParams.set("topic" + i, t);
  url.searchParams.append("timestamp", "gte:" + from + ".000000000");
  url.searchParams.append(
    "timestamp",
    "lte:" + (to === tip ? block.timestamp.to : to + ".999999999"),
  );
  url.searchParams.set("limit", "2");
  const page = await json<{ logs: Log[]; links: { next: string | null } }>(
    url.href,
  );
  check(page.logs.length <= 1 && !page.links.next);
  if (!page.logs.length) {
    if (to === tip) throw Error("Mirror event is not indexed yet");
    return { state: { ...state, from: to + 1 }, next: Date.now() };
  }
  const log = page.logs[0]!;
  check(
    Number(log.timestamp.split(".")[0]) >= from &&
      Number(log.timestamp.split(".")[0]) <= to &&
      log.timestamp <= block.timestamp.to,
  );
  return {
    state: {
      ...state,
      record: outcomeRecord(a.id, stage, offer.loanId, offerId, loan, log),
    },
    next: Date.now(),
  };
}
