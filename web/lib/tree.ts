import { createPublicClient, formatUnits, getAddress, http, type Address } from "viem";
import { hederaTestnet } from "viem/chains";
import { deployment, heirloanAbi } from "../generated/heirloan";

const mirror = "https://testnet.mirrornode.hedera.com";

export function usdc(value: bigint) {
  return formatUnits(value, 6);
}

export type CreditRow = {
  address: Address;
  parent: Address;
  depth: number;
  base: bigint;
  incoming: bigint;
  outgoing: bigint;
  earned: bigint;
  debt: bigint;
  limit: bigint;
};

async function getMirror<T>(path: string): Promise<T> {
  const url = new URL(path, mirror);
  if (url.origin !== mirror || !url.pathname.startsWith("/api/v1/")) throw Error("Invalid Mirror Node link");
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error("Mirror Node could not confirm the block or seed registrations.");
  return response.json() as Promise<T>;
}

export async function readTree() {
  if (!deployment || deployment.chainId !== hederaTestnet.id) throw Error("Invalid deployment network");
  const address = getAddress(deployment.diamond);
  const rpc = createPublicClient({ chain: hederaTestnet, transport: http(process.env.HEDERA_RPC_URL || "https://testnet.hashio.io/api") });
  const latest = await getMirror<{ blocks: { number: number; timestamp: { to: string } }[] }>("/api/v1/blocks?order=desc&limit=1");
  const block = latest.blocks[0];
  if (!block) throw Error("Mirror Node returned no consensus block");
  const blockNumber = BigInt(block.number);
  const contract = { abi: heirloanAbi, address, blockNumber } as const;
  const totals = await rpc.readContract({ ...contract, functionName: "totals" });
  const rows: CreditRow[] = [];
  const seen = new Set<Address>();
  async function visit(user: Address) {
    const canonical = getAddress(user);
    if (seen.has(canonical)) throw Error("Duplicate tree entry in credit snapshot");
    seen.add(canonical);
    const account = await rpc.readContract({ ...contract, functionName: "account", args: [user] });
    rows.push({ address: user, ...account });
    let cursor = 0n;
    for (;;) {
      const [children, next] = await rpc.readContract({ ...contract, functionName: "children", args: [user, cursor, 64n] });
      for (const child of children) await visit(child);
      if (children.length < 64) break;
      if (next <= cursor) throw Error("Invalid child cursor");
      cursor = next;
    }
  }
  let rootCursor = 0n;
  for (;;) {
    const [roots, next] = await rpc.readContract({ ...contract, functionName: "seeds", args: [rootCursor, 64n] });
    for (const root of roots) await visit(root);
    if (roots.length < 64) break;
    if (next <= rootCursor) throw Error("Invalid seed cursor");
    rootCursor = next;
  }
  if (rows.reduce((sum, row) => sum + row.limit, 0n) !== totals[0] + totals[1]) throw Error("Mirror index and credit totals disagree");
  return { rows, totals, blockNumber, address };
}
