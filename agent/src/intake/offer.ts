import {
  BaseError,
  ExecutionRevertedError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import {
  deployment,
  heirloanAbi as abi,
} from "../../../web/generated/heirloan";
import { parseApplication, type Application } from "./application";
import type { Env } from "./live";
import type { EventLease, Row } from "./store";
import type { UnderwritingDecision } from "../underwriting";

const seed = "0x27948195325941D2Cb528c075338335EdF02c79C";
const reserveTinybars = 300_000_000n;
const weibarsPerTinybar = 10_000_000_000n;
class Review extends Error {}
function requireMatch(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Review(message);
}

type Action =
  | { kind: "sponsor"; delta: string }
  | { kind: "offer" }
  | { kind: "fund"; offerId: string };
type Pending = { action: Action; raw: Hex; hash: Hex; nonce: number };
type Confirmation = { kind: Action["kind"]; hash: Hex; block: string };
type Cursor = {
  pending?: Pending;
  confirmed: Confirmation[];
  offerId?: string;
  status?: "funded" | "review-required";
  note?: string;
};
type Terms = {
  borrower: Address;
  sponsor: Address;
  applicationId: Hex;
  principal: bigint;
  interest: bigint;
  term: bigint;
  expiresAt: bigint;
  funder: Address;
  config: { reserve: bigint };
};
type Chain = {
  now(): Promise<bigint>;
  borrower(): Promise<{
    parent: Address;
    activeLoan: bigint;
    limit: bigint;
    debt: bigint;
  }>;
  terms(id: bigint): Promise<Terms>;
  sign(action: Action): Promise<Pending>;
  receipt(hash: Hex): Promise<TransactionReceipt | null>;
  relay(pending: Pending): Promise<void>;
};

function calldata(action: Action, a: Application, interest: number) {
  if (action.kind === "sponsor")
    return encodeFunctionData({
      abi,
      functionName: "sponsor",
      args: [
        a.account,
        BigInt(action.delta),
        a.id,
        BigInt(a.expiry),
        a.consent,
      ],
    });
  if (action.kind === "offer")
    return encodeFunctionData({
      abi,
      functionName: "offer",
      args: [
        a.account,
        BigInt(a.principal),
        BigInt(a.termSeconds),
        BigInt(interest),
        BigInt(a.expiry),
        a.id,
      ],
    });
  return encodeFunctionData({
    abi,
    functionName: "fundSchedule",
    args: [BigInt(action.offerId)],
  });
}

async function connect(
  env: Env,
  a: Application,
  interest: number,
  diamond: Address,
): Promise<Chain> {
  requireMatch(
    env.RISK_BUYER_KEY &&
      getAddress(env.SPONSOR_ADDRESS) === seed &&
      env.APPLICATION_SELLER === "0.0.11736783",
    "Expected dedicated testnet seed",
  );
  const signer = privateKeyToAccount(env.RISK_BUYER_KEY);
  requireMatch(signer.address === seed, "Signer does not own the seed");
  const rpc = createPublicClient({
    chain: hederaTestnet,
    transport: http(env.HEDERA_RPC_URL || "https://testnet.hashio.io/api"),
  });
  requireMatch((await rpc.getChainId()) === 296, "Wrong testnet");
  const contract = { abi, address: diamond } as const;
  return {
    now: async () => (await rpc.getBlock()).timestamp,
    borrower: () =>
      rpc.readContract({
        ...contract,
        functionName: "account",
        args: [a.account],
      }),
    terms: (id) =>
      rpc.readContract({ ...contract, functionName: "offerTerms", args: [id] }),
    async sign(action) {
      if (action.kind !== "fund") {
        const [config] = await rpc.readContract({
          ...contract,
          functionName: "scheduleConfig",
        });
        requireMatch(
          config.reserve === reserveTinybars,
          "Schedule reserve changed",
        );
      }
      const limits = await rpc.readContract({
        ...contract,
        functionName: "limits",
      });
      requireMatch(!limits.paused, "Credit risk is paused");
      const data = calldata(action, a, interest);
      const value =
        action.kind === "fund" ? reserveTinybars * weibarsPerTinybar : 0n;
      const call = { account: seed as Address, to: diamond, data, value };
      await rpc.call(call);
      const [estimate, gasPrice, nonce, balance] = await Promise.all([
        rpc.estimateGas(call),
        rpc.getGasPrice(),
        rpc.getTransactionCount({ address: seed, blockTag: "pending" }),
        rpc.getBalance({ address: seed }),
      ]);
      const padded = (estimate * 5n) / 4n + 30_000n;
      const gas = padded < 160_000n ? 160_000n : padded;
      requireMatch(
        gas <= 6_000_000n && gasPrice > 0n && gasPrice <= 4_000_000_000_000n,
        "Estimated transaction fee exceeds bounds",
      );
      requireMatch(
        balance >= gas * gasPrice + value,
        "Insufficient seed HBAR for schedule or transaction fee",
      );
      const raw = await signer.signTransaction({
        type: "legacy",
        chainId: 296,
        nonce,
        to: diamond,
        data,
        value,
        gas,
        gasPrice,
      });
      return { action, raw, hash: keccak256(raw), nonce };
    },
    async receipt(hash) {
      try {
        return await rpc.getTransactionReceipt({ hash });
      } catch (e) {
        if (e instanceof TransactionReceiptNotFoundError) return null;
        throw e;
      }
    },
    async relay(p) {
      const hash = await rpc.sendRawTransaction({
        serializedTransaction: p.raw,
      });
      requireMatch(
        hash === p.hash,
        "Relay returned an unexpected transaction hash",
      );
    },
  };
}

function confirm(
  p: Pending,
  r: TransactionReceipt,
  a: Application,
  interest: number,
  diamond: Address,
) {
  requireMatch(
    r.transactionHash === p.hash &&
      r.status === "success" &&
      r.from.toLowerCase() === seed.toLowerCase() &&
      r.to?.toLowerCase() === diamond.toLowerCase(),
    "Offer transaction reverted or receipt differs",
  );
  const logs = r.logs.filter(
    (l) => l.address.toLowerCase() === diamond.toLowerCase(),
  );
  if (p.action.kind === "offer") {
    const [e] = parseEventLogs({ abi, logs, eventName: "Offered" });
    requireMatch(
      e &&
        e.args.offerId > 0n &&
        e.args.borrower === a.account &&
        e.args.sponsor === seed &&
        e.args.applicationId === a.id &&
        e.args.principal === BigInt(a.principal) &&
        e.args.interest === BigInt(interest) &&
        e.args.term === BigInt(a.termSeconds) &&
        e.args.expiresAt === BigInt(a.expiry),
      "Offer receipt does not attest agreed terms",
    );
    return e.args.offerId.toString();
  }
  if (p.action.kind === "sponsor") {
    const [e] = parseEventLogs({ abi, logs, eventName: "DelegationChanged" });
    requireMatch(
      e &&
        e.args.parent === seed &&
        e.args.child === a.account &&
        e.args.applicationId === a.id &&
        e.args.newAmount - e.args.oldAmount === BigInt(p.action.delta),
      "Delegation receipt mismatch",
    );
  } else {
    const [e] = parseEventLogs({ abi, logs, eventName: "ScheduleFunded" });
    requireMatch(
      e &&
        e.args.offerId === BigInt(p.action.offerId) &&
        e.args.funder === seed &&
        e.args.reserveTinybars === reserveTinybars,
      "Schedule funding receipt mismatch",
    );
  }
}

export async function runOffer(
  chain: Chain,
  a: Application,
  interest: number,
  diamond: Address,
  state: Cursor,
) {
  try {
    if (state.status) return { state, next: null };
    if (state.pending) {
      const p = state.pending;
      requireMatch(
        keccak256(p.raw) === p.hash,
        "Persisted signed transaction hash mismatch",
      );
      const receipt = await chain.receipt(p.hash);
      if (!receipt) {
        await chain.relay(p);
        return { state, next: Date.now() + 5000 };
      }
      const id = confirm(p, receipt, a, interest, diamond);
      const confirmed = [
        ...state.confirmed,
        {
          kind: p.action.kind,
          hash: p.hash,
          block: receipt.blockNumber.toString(),
        },
      ];
      const updated: Cursor = { confirmed, offerId: id ?? state.offerId };
      if (p.action.kind === "fund")
        return { state: { ...updated, status: "funded" }, next: null };
      return { state: updated, next: Date.now() };
    }
    requireMatch(
      (await chain.now()) < BigInt(a.expiry),
      "Offer authorization expired",
    );
    let action: Action;
    if (state.offerId) {
      const t = await chain.terms(BigInt(state.offerId));
      requireMatch(
        t.borrower === a.account &&
          t.sponsor === seed &&
          t.applicationId === a.id &&
          t.principal === BigInt(a.principal) &&
          t.term === BigInt(a.termSeconds) &&
          t.expiresAt === BigInt(a.expiry) &&
          t.interest === BigInt(interest) &&
          t.config.reserve === reserveTinybars,
        "Live offer differs from approved terms",
      );
      requireMatch(
        t.funder === zeroAddress,
        "Offer already funded outside this journal",
      );
      action = { kind: "fund", offerId: state.offerId };
    } else {
      const child = await chain.borrower();
      requireMatch(
        (child.parent === zeroAddress || child.parent === seed) &&
          child.activeLoan === 0n,
        "Borrower parent or outstanding loan changed",
      );
      const delta = BigInt(a.principal) - (child.limit - child.debt);
      if (delta > 0n) {
        requireMatch(
          !state.confirmed.some((c) => c.kind === "sponsor"),
          "Borrower capacity changed after sponsorship",
        );
        action = { kind: "sponsor", delta: delta.toString() };
      } else {
        requireMatch(child.parent === seed, "Applicant has no seed edge");
        action = { kind: "offer" };
      }
    }
    const pending = await chain.sign(action);
    return { state: { ...state, pending }, next: Date.now() };
  } catch (error) {
    if (
      error instanceof Review ||
      (!state.pending &&
        error instanceof BaseError &&
        error.walk((e) => e instanceof ExecutionRevertedError) instanceof
          ExecutionRevertedError)
    ) {
      return {
        state: {
          ...state,
          status: "review-required",
          note:
            error instanceof Review
              ? error.message
              : "Contract simulation reverted",
        },
        next: null,
      };
    }
    throw error;
  }
}

export async function advanceOffer(
  lease: EventLease,
  row: Row,
  env: Env,
): Promise<{ state: unknown; next: number | null }> {
  const a = row.application,
    d = row.decision as UnderwritingDecision | undefined;
  requireMatch(
    deployment?.chainId === 296 &&
      lease.kind === "offer" &&
      lease.applicationId === a.id &&
      row.receipt?.status === "confirmed" &&
      row.status === "decided" &&
      d?.action === "lend" &&
      d.applicationId === a.id &&
      d.principal === a.principal &&
      d.termSeconds === a.termSeconds &&
      Number.isSafeInteger(d.interest) &&
      d.interest > 0,
    "Expected a paid, finalized lend decision for this application",
  );
  const checked = await parseApplication(a, {
    diamond: deployment.diamond,
    sponsor: seed,
  });
  const chain = await connect(env, checked, d.interest, deployment.diamond);
  return runOffer(
    chain,
    checked,
    d.interest,
    deployment.diamond,
    (lease.state ?? { confirmed: [] }) as Cursor,
  );
}
