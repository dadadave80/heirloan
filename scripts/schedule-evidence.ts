// Strict Mirror evidence shared by scheduled defaults and already-repaid loan callbacks.
import { getAddress, hexlify, id, keccak256, Interface } from "ethers";
import { check } from "./fixture-transactions";
export const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
export type Retrieve = (path: string) => Promise<unknown>;
export async function mirrorJson(path: string): Promise<unknown> {
  check(
    path.startsWith("/") && !path.startsWith("//"),
    "Unexpected Mirror request",
  );
  const r = await fetch(MIRROR + path, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  check(r.ok, "Mirror evidence unavailable: " + r.status);
  return r.json();
}
export function fields(x: unknown): Record<string, unknown> {
  check(
    typeof x === "object" && x !== null && !Array.isArray(x),
    "Expected Mirror object",
  );
  return Object.fromEntries(Object.entries(x));
}
export function rows(x: unknown): unknown[] {
  check(Array.isArray(x), "Expected Mirror array");
  return x;
}
export function text(x: unknown, re: RegExp, label: string) {
  check(typeof x === "string" && re.test(x), "Invalid Mirror " + label);
  return x;
}
const consensus = /^\d{10}\.\d{9}$/,
  account = /^0\.0\.[1-9]\d*$/,
  address = /^0x[\da-f]{40}$/i,
  hexData = /^0x(?:[\da-f]{2})*$/i;
function integer(v: unknown, label: string) {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  check(
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    "Invalid Mirror " + label,
  );
  return n;
}
export function logPage(x: unknown) {
  const page = fields(x),
    links = fields(page.links),
    next = links.next;
  check(
    next === null || (typeof next === "string" && next.startsWith("/api/v1/")),
    "Invalid Mirror pagination",
  );
  return {
    next,
    logs: rows(page.logs).map((value) => {
      const l = fields(value);
      return {
        address: getAddress(text(l.address, address, "log address")),
        data: text(l.data, hexData, "log data"),
        topics: rows(l.topics).map((v) =>
          text(v, /^0x[\da-f]{64}$/i, "event topic"),
        ),
        timestamp: text(l.timestamp, consensus, "log timestamp"),
      };
    }),
  };
}
export function nativeDigest(v: unknown) {
  const hash = text(v, /^[a-z0-9+/]{64}$/i, "SHA-384 transaction hash");
  const bytes = Buffer.from(hash, "base64");
  check(
    bytes.length === 48 && bytes.toString("base64") === hash,
    "Noncanonical native transaction hash",
  );
  return { base64: hash, hex: hexlify(bytes), digest: keccak256(bytes) };
}
export async function nativeContract(
  alias: string,
  load: Retrieve = mirrorJson,
) {
  const c = fields(await load("/contracts/" + alias));
  check(
    getAddress(text(c.evm_address, address, "contract alias")) === alias &&
      c.deleted === false,
    "Wrong native contract alias",
  );
  return text(c.contract_id, account, "contract ID");
}
const scheduledEvent = new Interface([
  "event Scheduled(uint256 indexed loanId,address indexed payer,address indexed schedule,uint256 expiry,uint256 gasLimit,uint256 reserveTinybars)",
]);
export async function originalSchedule(
  target: string,
  payer: string,
  schedule: string,
  loanId: bigint,
  load: Retrieve = mirrorJson,
) {
  const scheduleId = "0.0." + BigInt(schedule);
  const metadata = fields(await load("/schedules/" + scheduleId));
  check(
    metadata.schedule_id === scheduleId,
    "Incorrect schedule creation record",
  );
  const created = BigInt(
    text(metadata.consensus_timestamp, consensus, "schedule creation").split(
      ".",
    )[0]!,
  );
  const [topic0, topic1] = scheduledEvent.encodeFilterTopics("Scheduled", [
    loanId,
  ]);
  const page = logPage(
    await load(
      "/contracts/" +
        target +
        "/results/logs?order=asc&limit=2&timestamp=gte:" +
        String(created - 2n) +
        "&timestamp=lte:" +
        String(created + 2n) +
        "&topic0=" +
        topic0 +
        "&topic1=" +
        topic1,
    ),
  );
  check(
    page.logs.length === 1 && page.next === null,
    "Missing unique original schedule event",
  );
  const log = page.logs[0]!,
    args = scheduledEvent.decodeEventLog("Scheduled", log.data, log.topics);
  check(
    getAddress(log.address) === getAddress(target) &&
      args.loanId === loanId &&
      getAddress(args.payer) === getAddress(payer) &&
      getAddress(args.schedule) === getAddress(schedule) &&
      args.gasLimit > 0n &&
      args.reserveTinybars > 0n,
    "Original schedule event mismatch",
  );
  return {
    expiry: BigInt(args.expiry),
    gasLimit: BigInt(args.gasLimit),
    reserveTinybars: BigInt(args.reserveTinybars),
  };
}
const finalize = new Interface(["function finalize(uint256)"]);
export async function scheduledEvidence(
  target: string,
  payer: string,
  schedule: string,
  loanId: bigint,
  gasLimit: bigint,
  load: Retrieve = mirrorJson,
) {
  const scheduleId = "0.0." + BigInt(schedule),
    s = fields(await load("/schedules/" + scheduleId));
  check(s.schedule_id === scheduleId, "Wrong native schedule");
  const expiry = text(s.expiration_time, consensus, "expiry");
  if (s.executed_timestamp === null)
    return { status: "pending" as const, scheduleId, expiry };
  const timestamp = text(s.executed_timestamp, consensus, "execution time");
  const [targetId, payerId, facts] = await Promise.all([
    nativeContract(target, load),
    nativeContract(payer, load),
    load("/transactions?timestamp=" + timestamp),
  ]);
  check(s.payer_account_id === payerId, "Wrong native schedule payer");
  const candidates = rows(fields(facts).transactions)
    .map(fields)
    .filter(
      (t) =>
        t.consensus_timestamp === timestamp &&
        t.scheduled === true &&
        t.name === "CONTRACTCALL" &&
        t.entity_id === targetId,
    );
  check(candidates.length === 1, "Ambiguous or missing executed CONTRACTCALL");
  const tx = candidates[0]!;
  check(tx.result === "SUCCESS", "Native scheduled call did not succeed");
  const txId = text(
    tx.transaction_id,
    /^0\.0\.[1-9]\d*-\d{10}-\d{9}$/,
    "transaction ID",
  );
  const fee = integer(tx.charged_tx_fee, "charged fee"),
    debits = rows(tx.transfers)
      .map(fields)
      .filter((t) => t.account === payerId);
  check(
    fee > 0 && debits.length === 1 && debits[0]?.amount === -fee,
    "Payer debit differs from charged fee",
  );
  const hash = nativeDigest(tx.transaction_hash);
  const result = fields(
    await load("/contracts/" + targetId + "/results/" + timestamp),
  );
  const to = getAddress(text(result.to, address, "callback target"));
  const gas = integer(result.gas_used, "gas used"),
    block = integer(result.block_number, "callback block");
  check(
    result.result === "SUCCESS" &&
      result.timestamp === timestamp &&
      (to === target || BigInt(to) === BigInt(targetId.slice(4))) &&
      gas > 0 &&
      BigInt(gas) <= gasLimit &&
      block > 0,
    "Unexpected native contract result",
  );
  check(
    text(
      result.function_parameters,
      hexData,
      "function parameters",
    ).toLowerCase() ===
      finalize.encodeFunctionData("finalize", [loanId]).toLowerCase(),
    "Wrong scheduled finalize calldata",
  );
  return {
    status: "confirmed" as const,
    scheduleId,
    expiry,
    timestamp,
    hash,
    txId,
    gas,
    block,
    fee,
    payerId,
    targetId,
    scheduleLink: MIRROR + "/schedules/" + scheduleId,
    executionLink: MIRROR + "/transactions?timestamp=" + timestamp,
    executionHashScan: "https://hashscan.io/testnet/transaction/" + timestamp,
  };
}
