import {
  createPublicClient,
  getAddress,
  http,
  isHash,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { deployment, heirloanAbi } from "../generated/heirloan";
import manifest from "../generated/conservation.json";
import { readTree } from "./tree";
type Receipt = { hash: Hex; child: Address; block: number };
type Manifest = {
  diamond: Address;
  sponsor: Address;
  beforeBlock: number;
  afterBlock: number;
  receipts: Receipt[];
};
type Snapshot = Awaited<ReturnType<typeof readTree>>;
export function conservationSnapshots(
  before: Snapshot,
  after: Snapshot,
  sponsor: Address,
  steps: { child: Address; allocation: bigint }[],
) {
  const account = (tree: Snapshot, address: Address) =>
    tree.rows.find((r) => r.address.toLowerCase() === address.toLowerCase());
  const first = account(before, sponsor),
    last = account(after, sponsor);
  if (
    !first ||
    !last ||
    steps.length !== 20 ||
    new Set(steps.map((s) => getAddress(s.child))).size !== steps.length
  )
    throw Error("Invalid sponsor or receipt set");
  const total = steps.reduce((sum, { child, allocation }) => {
    const entry = account(after, child);
    if (
      account(before, child) ||
      !entry ||
      allocation <= 0n ||
      entry.parent.toLowerCase() !== sponsor.toLowerCase() ||
      entry.incoming !== allocation ||
      entry.limit !== allocation
    )
      throw Error("Child allocation differs from the verified snapshots");
    return sum + allocation;
  }, 0n);
  if (
    first.limit !== last.limit + total ||
    before.totals[0] + before.totals[1] !== after.totals[0] + after.totals[1]
  )
    throw Error("Credit did not reconcile");
  return {
    start: first.limit,
    end: last.limit,
    total,
    aggregate: before.totals[0] + before.totals[1],
  };
}
export async function conservation() {
  const m: Manifest | null = manifest as Manifest | null;
  if (!m) return null;
  if (
    !deployment ||
    getAddress(m.diamond) !== getAddress(deployment.diamond) ||
    m.receipts.length !== 20 ||
    !Number.isSafeInteger(m.beforeBlock) ||
    !Number.isSafeInteger(m.afterBlock) ||
    m.beforeBlock >= m.afterBlock
  )
    throw Error("Missing fixture evidence");
  const rpc = createPublicClient({
    chain: hederaTestnet,
    transport: http(
      process.env.HEDERA_RPC_URL || "https://testnet.hashio.io/api",
    ),
  });
  const steps: {
    hash: Hex;
    block: number;
    transactionIndex: number;
    child: Address;
    allocation: bigint;
  }[] = [];
  for (let i = 0; i < m.receipts.length; i += 4) {
    steps.push(
      ...(await Promise.all(
        m.receipts.slice(i, i + 4).map(async (entry) => {
          if (
            !isHash(entry.hash) ||
            entry.block <= m.beforeBlock ||
            entry.block > m.afterBlock
          )
            throw Error("Invalid delegation receipt");
          const receipt = await rpc.getTransactionReceipt({ hash: entry.hash });
          if (
            receipt.status !== "success" ||
            receipt.blockNumber !== BigInt(entry.block)
          )
            throw Error("Unconfirmed delegation");
          const events = parseEventLogs({
            abi: heirloanAbi,
            eventName: "DelegationChanged",
            logs: receipt.logs.filter(
              (l) => getAddress(l.address) === getAddress(m.diamond),
            ),
          });
          const event = events[0]?.args;
          if (
            events.length !== 1 ||
            !event ||
            getAddress(event.parent) !== getAddress(m.sponsor) ||
            getAddress(event.child) !== getAddress(entry.child) ||
            event.oldAmount !== 0n
          )
            throw Error("Unverified delegation");
          return { ...entry, transactionIndex: receipt.transactionIndex, allocation: event.newAmount };
        }),
      )),
    );
  }
  steps.sort((a, b) => a.block - b.block || a.transactionIndex - b.transactionIndex);
  const [before, after] = await Promise.all([
    readTree(m.beforeBlock),
    readTree(m.afterBlock),
  ]);
  return {
    ...conservationSnapshots(before, after, m.sponsor, steps),
    steps,
    sponsor: m.sponsor,
    before: m.beforeBlock,
    after: m.afterBlock,
  };
}
