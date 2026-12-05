import {
  Interface,
  JsonRpcProvider,
  Contract,
  getAddress,
  ZeroAddress,
  id,
} from "ethers";
import { join } from "node:path";
import {
  book,
  isolatedDiamond,
  type Book,
  type BookKind,
  type Evidence,
} from "../agent/src/books";
import { heirloanAbi, deployment } from "../web/generated/heirloan";
import { nativeContract, scheduledEvidence } from "./schedule-evidence";
import { publishVerified } from "./publish-verified-books";
import { check } from "./fixture-transactions";
import type { JournalRecord } from "../agent/src/journal";
const publicDiamond = getAddress(deployment!.diamond),
  isolated = getAddress(isolatedDiamond),
  seed = "0x27948195325941D2Cb528c075338335EdF02c79C",
  seedId = "0.0.11736783",
  asset = "0.0.429274";
const token = getAddress("0x0000000000000000000000000000000000068cda"),
  factory = getAddress("0xB4706aAf35D64Cc2ab9e67daAC1cad94101280a2"),
  abi = new Interface(heirloanAbi);
export const depthPath = [
  seed,
  "0x2c3eb118e6e248066d013ee0AfB7A53ff68e380e",
  "0x9c3A83210A8133B603e164192805169D82CF5CB5",
  "0xD6c9498441F80C7Ea6021BA3f59C6B32d4B1ac82",
  "0xdd1aAAD388CB37C0457A2ded1D2c8BEcfc25A4e8",
  "0x97732bf5ab94bFc799e9B5B6dFaCbDb5aAA8DAdF",
  "0xA5A44ee59D295Af4d294803628f793a47C8EE696",
  "0x5BF5d5739CCBBc3103aED76246b5A79CA8eaE65a",
  "0x966A6819aF293C8d383010A215e02333454A516d",
].map((a) => getAddress(a));
const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
  batchMaxCount: 1,
});
const hrc = new Interface([
  "function approve(address,uint256) returns(bool)",
  "function associate() returns(int32)",
]);
const fixtureFactory = new Interface([
  "function deployStrict((bytes32,uint64,bytes4[])[],(address,uint8,bytes4[])[],address,bytes,bytes32) returns(address)",
  "function predict(address,bytes32) view returns(address)",
]);
type Native = {
  transaction_id: string;
  name: string;
  result: string;
  nonce: number;
  scheduled: boolean;
  consensus_timestamp: string;
  charged_tx_fee: number;
  transfers: { account: string; amount: number }[];
  token_transfers: { token_id: string; account: string; amount: number }[];
};
type Log = { address: string; topics: string[]; data: string };
type Result = {
  hash: string;
  result: string;
  from: string;
  to: string;
  timestamp: string;
  block_number: number;
  amount: number;
  function_parameters: string;
  logs: Log[];
};
async function get<T>(path: string): Promise<T> {
  const r = await fetch("https://testnet.mirrornode.hedera.com/api/v1" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  check(r.ok, "Native source unavailable " + path);
  return (await r.json()) as T;
}
export async function nativeAccount(alias: string) {
  const a = await get<{
    account: string;
    evm_address: string;
    deleted: boolean;
  }>("/accounts/" + alias + "?transactions=false");
  check(
    /^0\.0\.[1-9]\d*$/.test(a.account) &&
      getAddress(a.evm_address) === getAddress(alias) &&
      !a.deleted,
    "Native account binding differs",
  );
  return a.account;
}
function debit(n: Native, who: string) {
  return n.transfers
    .filter((x) => x.account === who)
    .reduce((sum, x) => sum + x.amount, 0);
}
function onlyLog(logs: Log[], address: string, event: string) {
  const matched = logs.filter(
    (l) =>
      getAddress(l.address) === address &&
      l.topics[0] === abi.getEvent(event)!.topicHash,
  );
  check(matched.length === 1, "Missing unique " + event);
  return abi.parseLog(matched[0]!)!.args;
}
export function tagReceiptCounts(lines: Book[]) {
  const counts = new Map<string, number>();
  for (const l of lines)
    counts.set(l.body.timestamp, (counts.get(l.body.timestamp) ?? 0) + 1);
  return lines.map((l) =>
    book(
      l.body.kind,
      {
        ...l.body,
        ...(counts.get(l.body.timestamp)! > 1
          ? { receiptLineCount: counts.get(l.body.timestamp)! }
          : {}),
      },
      {
        ...(l.loanId ? { loanId: l.loanId } : {}),
        ...(l.applicationId ? { applicationId: l.applicationId } : {}),
      },
    ),
  );
}
export function ordinaryRows(
  parent: Native,
  related: Native[],
  links?: { next: string | null },
) {
  check(
    related.every((t) => t.transaction_id === parent.transaction_id),
    "Wrong native group identifier",
  );
  const group = related.filter((t) => !t.scheduled);
  check(
    group.some(
      (t) =>
        t.nonce === 0 && t.consensus_timestamp === parent.consensus_timestamp,
    ) &&
      group.filter((t) => t.nonce === 0).length === 1 &&
      (links === undefined || links.next === null) &&
      group.every(
        (t) =>
          t.transaction_id === parent.transaction_id &&
          t.result === "SUCCESS" &&
          !t.scheduled,
      ),
    "Invalid native transaction group",
  );
  return group;
}
export async function txGroup(hash: string) {
  check(/^0x[0-9a-f]{64}$/.test(hash), "Invalid public EVM hash");
  const result = await get<Result>("/contracts/results/" + hash);
  check(
    result.hash.toLowerCase() === hash &&
      result.result === "SUCCESS" &&
      /^\d{10}\.\d{9}$/.test(result.timestamp),
    "Wrong confirmed EVM execution",
  );
  const first = await get<{ transactions: Native[] }>(
    "/transactions?timestamp=" + result.timestamp,
  );
  const matches = first.transactions.filter(
    (t) =>
      t.nonce === 0 &&
      !t.scheduled &&
      t.name === "ETHEREUMTRANSACTION" &&
      t.consensus_timestamp === result.timestamp &&
      t.result === "SUCCESS",
  );
  check(matches.length === 1, "Missing unique native parent");
  const parent = matches[0]!;
  const { transactions: related, links } = await get<{
    transactions: Native[];
    links?: { next: string | null };
  }>("/transactions/" + parent.transaction_id);
  const group = ordinaryRows(parent, related, links);
  return { result, parent, group };
}
export function checkUSDC(
  group: Native[],
  payer: string,
  seller: string,
  amount: number,
) {
  check(
    group.every((t) => t.token_transfers.every((x) => x.token_id === asset)),
    "Unsupported token movement",
  );
  const rows = group.filter((t) =>
    t.token_transfers.some((x) => x.token_id === asset),
  );
  check(
    rows.length === 1 && rows[0]!.result === "SUCCESS",
    "Missing unique native USDC leg",
  );
  const row = rows[0]!,
    legs = row.token_transfers;
  check(
    legs.length === 2 &&
      legs.every((t) => t.token_id === asset) &&
      legs.some((t) => t.account === payer && t.amount === -amount) &&
      legs.some((t) => t.account === seller && t.amount === amount),
    "Native USDC transfer differs",
  );
  return row;
}
const stamps = (n: Native) => ({
  transactionId: n.transaction_id,
  timestamp: n.consensus_timestamp,
  nonce: n.nonce,
  ...(n.scheduled ? { scheduled: true as const } : {}),
});
export function confirmDefaultLogs(
  logs: Log[],
  target: string,
  auxiliary: boolean,
  loanId: bigint,
) {
  const path = auxiliary ? [seed] : depthPath,
    leaf = path.at(-1)!,
    principal = auxiliary ? 50000n : 1n;
  check(
    target === (auxiliary ? isolated : publicDiamond),
    "Unexpected fixture contract",
  );
  const e = onlyLog(logs, target, "Defaulted");
  check(
    e.loanId === loanId && e.borrower === leaf && e.principal === principal,
    "Wrong native default",
  );
  const losses = logs
    .filter(
      (l) =>
        getAddress(l.address) === target &&
        l.topics[0] === abi.getEvent("LossApplied")!.topicHash,
    )
    .map((l) => abi.parseLog(l)!.args);
  check(
    losses.length === path.length &&
      path.every(
        (alias, i) =>
          losses.filter(
            (l) =>
              l.loanId === loanId &&
              l.node === alias &&
              l.child === (path[i + 1] ?? ZeroAddress) &&
              l.edgeReduction === (i + 1 < path.length ? principal : 0n) &&
              l.baseBurn + l.earnedBurn === (i === 0 ? principal : 0n) &&
              (!auxiliary || l.earnedBurn === 0n),
          ).length === 1,
      ),
    "Loss allocation differs from actual seed capital",
  );
  const rootLoss = losses.find((l) => l.node === seed)!;
  const burns = logs.filter(
    (l) =>
      getAddress(l.address) === target &&
      l.topics[0] === abi.getEvent("SeedCapitalLoss")!.topicHash,
  );
  check(
    burns.length === (rootLoss.baseBurn === 0n ? 0 : 1),
    "Unexpected seed share burn",
  );
  if (burns.length) {
    const b = abi.parseLog(burns[0]!)!.args;
    check(
      b.seed === seed && b.amount === rootLoss.baseBurn,
      "Missing seed capital burn",
    );
  }
  return {
    baseBurn: BigInt(rootLoss.baseBurn),
    earnedBurn: BigInt(rootLoss.earnedBurn),
  };
}
export async function defaultBatch(
  scope: "public" | "isolated",
  hashes: Record<string, string>,
) {
  const auxiliary = scope === "isolated",
    target = auxiliary ? isolated : publicDiamond,
    principal = auxiliary ? 50000n : 1n,
    path = auxiliary ? [seed] : depthPath;
  check((await rpc.getNetwork()).chainId === 296n, "Wrong testnet");
  const predictor = new Contract(factory, fixtureFactory, rpc);
  if (auxiliary)
    check(
      getAddress(
        await predictor
          .getFunction("predict")
          .staticCall(seed, id("Heirloan isolated breaker fixture v1")),
      ) === target,
      "Wrong isolated factory prediction",
    );
  const fixture = auxiliary ? { fixture: "isolated-breaker" as const } : {};
  const leaf = path.at(-1)!,
    parentAlias = path.at(-2) ?? seed;
  const borrower = await nativeAccount(leaf),
    vault = await nativeContract(target);
  const contract = new Contract(target, abi, rpc);
  const app = auxiliary
    ? id("Heirloan isolated default v1:" + target)
    : id("Heirloan public depth fixture v1:" + target + ":" + leaf);
  const lines: Book[] = [],
    provenance: { step: string; hash: string; timestamp: string }[] = [];
  const required = auxiliary
    ? [
        "deploy",
        "limits",
        "schedule",
        "treasury",
        "allow-seed",
        "approve",
        "deposit",
        "offer",
        "fund",
        "borrow",
      ]
    : Array.from({ length: 8 }, (_, i) => "edge-" + (i + 1)).concat([
        "offer",
        "fund",
        "borrow",
      ]);
  check(
    required.every((key) => hashes[key]) &&
      Object.keys(hashes).every(
        (k) => required.includes(k) || (!auxiliary && k === "associate"),
      ) &&
      new Set(Object.values(hashes)).size === Object.keys(hashes).length,
    "Incomplete or unexpected fixture steps",
  );
  let offerId = 0n,
    loanId = 0n,
    callback: any;
  const add = (
    kind: BookKind,
    n: Native,
    payer: string,
    seller: string,
    amount: number,
    other: Partial<Evidence> = {},
  ) =>
    lines.push(
      book(
        kind,
        {
          ...stamps(n),
          ...fixture,
          payer,
          seller,
          amount,
          counterparty: "in-house",
          ...other,
        },
        loanId ? { loanId: String(loanId) } : {},
      ),
    );
  const method: Record<string, string> = {
    deploy: "deployStrict",
    limits: "configureLimits",
    schedule: "configureSchedule",
    treasury: "setPremiumTreasury",
    "allow-seed": "setSeed",
    approve: "approve",
    deposit: "deposit",
    offer: "offer",
    fund: "fundSchedule",
    associate: "associate",
    borrow: "borrow",
  };
  for (const step of [
    ...required.slice(0, -1),
    ...(hashes.associate ? ["associate"] : []),
    "borrow",
  ]) {
    const hash = hashes[step]!,
      { result, parent, group } = await txGroup(hash);
    const edge = step.startsWith("edge-") ? Number(step.slice(5)) : 0;
    const sender = edge
      ? path[edge - 1]!
      : step === "offer"
        ? parentAlias
        : ["borrow", "associate"].includes(step)
          ? leaf
          : seed;
    const senderId = await nativeAccount(sender);
    const expectedTo =
      step === "deploy"
        ? factory
        : ["approve", "associate"].includes(step)
          ? token
          : target;
    const decoder =
      step === "deploy"
        ? fixtureFactory
        : ["approve", "associate"].includes(step)
          ? hrc
          : abi;
    check(
      getAddress(result.to) === expectedTo &&
        [
          getAddress(sender),
          "0x" + BigInt(senderId.slice(4)).toString(16).padStart(40, "0"),
        ]
          .map((a) => a.toLowerCase())
          .includes(result.from.toLowerCase()),
      "Unexpected " + step + " sender or target",
    );
    const call = decoder.parseTransaction({ data: result.function_parameters });
    check(
      call?.name === (edge ? "sponsor" : method[step]),
      "Unexpected fixture calldata",
    );
    check(call, "Missing decoded call");
    const exactArgs: Record<string, unknown[]> = {
      limits: [100000, 500000, 50000, 86400],
      schedule: [8, 600000, 300000000],
      treasury: [seed],
      "allow-seed": [seed, true],
      approve: [target, 50000],
      deposit: [50000, seed],
      fund: [offerId],
      associate: [],
      borrow: [offerId, 1],
    };
    if (step in exactArgs)
      check(
        result.function_parameters.toLowerCase() ===
          decoder.encodeFunctionData(call.name, exactArgs[step]).toLowerCase(),
        "Wrong " + step + " arguments",
      );
    if (step === "deploy") {
      const original = await rpc.getTransaction(deployment!.transactionHash);
      check(original?.to === factory, "Missing original deployment");
      const initializer = fixtureFactory.parseTransaction({
        data: original.data,
      })!.args[2];
      const deployed = await new Contract(
        publicDiamond,
        ["function facets() view returns((address,bytes4[])[])"],
        rpc,
      )
        .getFunction("facets")
        .staticCall({ blockTag: result.block_number });
      const cuts = Array.from(deployed, (f: any) => [
        getAddress(f[0]),
        0,
        Array.from(f[1]).sort(),
      ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      check(
        cuts.length === 7 &&
          cuts.reduce((n, c) => n + (c[2] as unknown[]).length, 0) === 60,
        "Unexpected public facets",
      );
      const initialized = new Interface([
        "function initializeProduct(address)",
      ]).encodeFunctionData("initializeProduct", [seed]);
      check(
        result.function_parameters.toLowerCase() ===
          decoder
            .encodeFunctionData("deployStrict", [
              [],
              cuts,
              initializer,
              initialized,
              id("Heirloan isolated breaker fixture v1"),
            ])
            .toLowerCase(),
        "Isolated deployment differs from pinned public product",
      );
    }
    const reserve = step === "fund" ? 300000000 : 0;
    check(
      result.amount === reserve &&
        debit(parent, senderId) === -parent.charged_tx_fee - reserve &&
        group
          .filter((t) => t.nonce !== 0)
          .every(
            (t) =>
              t.charged_tx_fee === 0 &&
              t.transfers.every((x) => x.amount === 0),
          ),
      "Unaccounted native charges on " + step,
    );
    if (!["borrow", "deposit"].includes(step))
      check(
        group.every((t) => t.token_transfers.length === 0),
        "Unexpected token movement",
      );
    if (edge) {
      const event = onlyLog(result.logs, target, "DelegationChanged");
      check(
        event.parent === sender &&
          event.child === path[edge] &&
          event.oldAmount === 0n &&
          event.newAmount === 2n &&
          event.applicationId ===
            id("Heirloan public depth fixture v1:" + target + ":" + path[edge]),
        "Wrong depth edge",
      );
    }
    if (step === "offer") {
      const e = onlyLog(result.logs, target, "Offered");
      check(
        e.borrower === leaf &&
          e.sponsor === parentAlias &&
          e.applicationId === app &&
          e.principal === principal &&
          e.interest === 1n &&
          e.term === 120n,
        "Wrong fixture offer",
      );
      offerId = e.offerId;
    }
    if (step === "fund") {
      const e = onlyLog(result.logs, target, "ScheduleFunded");
      check(
        e.offerId === offerId &&
          e.funder === seed &&
          e.reserveTinybars === 300000000n &&
          debit(parent, vault) === reserve,
        "Unfunded fixture offer",
      );
      add("reserve", parent, seedId, vault, reserve);
    }
    if (step === "deposit") {
      check(
        call.args[0] === 50000n && call.args[1] === seed,
        "Unexpected isolated deposit",
      );
      add(
        "capital",
        checkUSDC(group, seedId, vault, 50000),
        seedId,
        vault,
        50000,
      );
    }
    if (step === "borrow") {
      const open = onlyLog(result.logs, target, "Borrowed");
      callback = onlyLog(result.logs, target, "Scheduled");
      loanId = open.loanId;
      check(
        open.offerId === offerId &&
          open.borrower === leaf &&
          open.principal === principal &&
          open.protocolPremium + open.delegationPremium === 1n &&
          callback.loanId === loanId &&
          callback.reserveTinybars === 300000000n,
        "Invalid draw/schedule link",
      );
      const payer = await nativeContract(callback.payer);
      check(
        debit(parent, vault) === -300000000 &&
          debit(parent, payer) === 300000000,
        "Wrong default reserve movement",
      );
      add("reserve", parent, vault, payer, 300000000);
      add(
        "draw",
        checkUSDC(group, vault, borrower, Number(principal)),
        vault,
        borrower,
        Number(principal),
      );
    }
    add("network", parent, senderId, "network", parent.charged_tx_fee);
    provenance.push({ step, hash, timestamp: parent.consensus_timestamp });
  }
  check(callback && loanId > 0n, "No fixture draw");
  const schedule = await scheduledEvidence(
    target,
    callback.payer,
    callback.schedule,
    loanId,
    callback.gasLimit,
  );
  check(
    schedule.status === "confirmed",
    "Native scheduled default has not settled",
  );
  const feePayer = await nativeContract(callback.payer),
    scheduledTx = await get<{ transactions: Native[] }>(
      "/transactions?timestamp=" + schedule.timestamp,
    );
  const matched = scheduledTx.transactions.filter(
    (n) =>
      n.scheduled &&
      n.transaction_id === schedule.txId &&
      n.name === "CONTRACTCALL" &&
      n.result === "SUCCESS" &&
      n.consensus_timestamp === schedule.timestamp,
  );
  check(
    matched.length === 1 &&
      matched[0]!.token_transfers.length === 0 &&
      matched[0]!.transfers.every(
        (t) => t.amount >= 0 || t.account === feePayer,
      ) &&
      debit(matched[0]!, feePayer) === -schedule.fee,
    "Wrong scheduled fee",
  );
  const eventSource = await get<{
    logs: Log[];
    result: string;
    timestamp: string;
  }>("/contracts/" + vault + "/results/" + schedule.timestamp);
  check(
    eventSource.result === "SUCCESS" &&
      eventSource.timestamp === schedule.timestamp,
    "Wrong callback result",
  );
  const rootLoss = confirmDefaultLogs(
    eventSource.logs,
    target,
    auxiliary,
    loanId,
  );
  const state = await contract
    .getFunction("loan")
    .staticCall(loanId, { blockTag: schedule.block });
  check(
    state.status === 3n &&
      state.borrower === leaf &&
      state.payer === callback.payer &&
      state.schedule === callback.schedule,
    "Contract loan is not defaulted at settlement",
  );
  add("loss", matched[0]!, vault, borrower, Number(principal), {
    beneficiary: seedId,
  });
  add("network", matched[0]!, feePayer, "network", schedule.fee);
  const outcome: JournalRecord = {
    v: 1,
    type: "outcome",
    id: "hedera-296:" + vault.slice(4) + ":loan-" + loanId + ":defaulted",
    loanId: String(loanId),
    body: {
      ...fixture,
      ...(auxiliary ? { fixtureDiamond: isolatedDiamond } : {}),
      diamond: vault,
      state: "defaulted",
      affiliation: "in-house",
      borrower,
      principalBaseUnits: String(principal),
      interestBaseUnits: "0",
      lostCapitalBaseUnits: String(rootLoss.baseBurn),
      rootBaseBurn: String(rootLoss.baseBurn),
      rootEarnedBurn: String(rootLoss.earnedBurn),
      schedule: schedule.scheduleId,
      settlementReceipt: schedule.timestamp,
    },
  };
  return {
    records: [...tagReceiptCounts(lines), outcome],
    provenance,
    scope,
    loanId: String(loanId),
    callback: schedule.timestamp,
  };
}
if (import.meta.main) {
  const [mode, scope, ...args] = process.argv.slice(2);
  check(
    ["--verify", "--testnet"].includes(mode!) &&
      (scope === "public" || scope === "isolated"),
    "Usage: --verify|--testnet public|isolated step=hash ...",
  );
  const pairs = args.map((v) => v.split("="));
  check(
    pairs.every((v) => v.length === 2) &&
      new Set(pairs.map((v) => v[0])).size === pairs.length,
    "Duplicate or malformed step",
  );
  try {
    const batch = await defaultBatch(scope, Object.fromEntries(pairs));
    console.log(
      JSON.stringify({
        scope,
        loanId: batch.loanId,
        callback: batch.callback,
        provenance: batch.provenance,
      }),
    );
    await publishVerified(
      batch.records,
      mode!,
      (home) => join(home, ".env-conservation", "hcs", scope + "-default"),
      false,
      true,
    );
  } finally {
    await rpc.destroy();
  }
}
