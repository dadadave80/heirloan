import {
  decodeEventLog,
  getAddress,
  toEventSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { deployment, heirloanAbi } from "../generated/heirloan";
type Log = {
  address: string;
  data: Hex;
  topics: [Hex, ...Hex[]];
  timestamp: string;
  block_number: number;
  index: number;
};
const settled = toEventSelector("Defaulted(uint256,address,uint256)"),
  applied = toEventSelector(
    "LossApplied(uint256,address,address,uint256,uint256,uint256)",
  );
export function lossPath(timestamp: string, logs: Log[]) {
  if (!deployment || !/^\d{10}\.\d{9}$/.test(timestamp))
    throw Error("Invalid settlement");
  const events = logs
    .filter((l) => l.topics[0] === settled || l.topics[0] === applied)
    .sort((a, b) => a.index - b.index);
  const block = events[0]?.block_number;
  if (
    !block ||
    !Number.isSafeInteger(block) ||
    events.some(
      (l) =>
        getAddress(l.address) !== getAddress(deployment!.diamond) ||
        l.block_number !== block ||
        l.timestamp !== timestamp,
    )
  )
    throw Error("Settlement mismatch");
  const decoded = events.map((l) =>
    decodeEventLog({ abi: heirloanAbi, topics: l.topics, data: l.data }),
  );
  const terminal = decoded.pop();
  if (terminal?.eventName !== "Defaulted" || terminal.args.principal <= 0n)
    throw Error("Missing native default");
  const { loanId, borrower, principal } = terminal.args;
  const seen = new Set<Address>();
  let remaining = principal,
    child: Address = zeroAddress;
  const path = decoded.map((e) => {
    if (
      e.eventName !== "LossApplied" ||
      e.args.loanId !== loanId ||
      e.args.child !== child ||
      seen.has(e.args.node) ||
      remaining <= 0n
    )
      throw Error("Disconnected loss path");
    const { node, edgeReduction, earnedBurn, baseBurn } = e.args;
    if (
      (!seen.size && node !== borrower) ||
      edgeReduction !== (seen.size ? remaining : 0n) ||
      earnedBurn + baseBurn > remaining
    )
      throw Error("Invalid branch loss");
    remaining -= earnedBurn + baseBurn;
    seen.add(node);
    child = node;
    return { node, edgeReduction, earnedBurn, baseBurn };
  });
  if (remaining !== 0n || !path.length || path.length > 9)
    throw Error("Incomplete loss settlement");
  return { loanId, borrower, principal, path, block, timestamp };
}
export async function settledLoss(timestamp: string) {
  if (!deployment || !/^\d{10}\.\d{9}$/.test(timestamp))
    throw Error("Invalid settlement");
  const base = "https://testnet.mirrornode.hedera.com/api/v1/";
  async function read<T>(path: string): Promise<T> {
    const res = await fetch(base + path, {
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      cache: "no-store",
    });
    if (!res.ok) throw Error("Native receipt unavailable");
    return res.json();
  }
  const [page, tx] = await Promise.all([
    read<{ logs: Log[]; links: { next: string | null } }>(
      "contracts/" +
        deployment.diamond +
        "/results/logs?timestamp=" +
        timestamp +
        "&limit=100",
    ),
    read<{
      transactions: {
        consensus_timestamp: string;
        result: string;
        scheduled: boolean;
        entity_id: string;
        name: string;
      }[];
    }>("transactions?timestamp=" + timestamp),
  ]);
  if (
    page.links.next ||
    tx.transactions.length !== 1 ||
    !tx.transactions.some(
      (t) =>
        t.consensus_timestamp === timestamp &&
        t.result === "SUCCESS" &&
        typeof t.scheduled === "boolean" &&
        (t.scheduled
          ? t.entity_id === "0.0.11737004" && t.name === "CONTRACTCALL"
          : true),
    )
  )
    throw Error("Unverified scheduled callback");
  return {
    ...lossPath(timestamp, page.logs),
    scheduled: tx.transactions[0]!.scheduled,
  };
}
