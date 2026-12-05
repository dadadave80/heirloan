import { createPublicClient, formatUnits, getAddress, http, type Address } from "viem";
import { hederaTestnet } from "viem/chains";
import { deployment, heirloanAbi } from "../generated/heirloan";

export function usdc(value: bigint) {
  return formatUnits(value, 6);
}

type CreditRow = {
  address: Address;
  parent: Address;
  depth: number;
  base: bigint;
  incoming: bigint;
  outgoing: bigint;
  earned: bigint;
  debt: bigint;
  activeLoan: bigint;
  limit: bigint;
};

type Page = readonly [readonly Address[], bigint];

export async function allAccounts(read: (cursor: bigint) => Promise<Page>) {
  const accounts: Address[] = [];
  let cursor = 0n;
  for (;;) {
    const [page, next] = await read(cursor);
    if (next !== cursor + BigInt(page.length)) throw Error("Credit register returned an inconsistent page");
    accounts.push(...page);
    if (page.length < 64) return accounts;
    cursor = next;
  }
}

async function latestConsensusBlock() {
  const response = await fetch("https://testnet.mirrornode.hedera.com/api/v1/blocks?order=desc&limit=1", {
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("Mirror Node could not confirm a consensus block");
  const latest: { blocks: { number: number }[] } = await response.json();
  return latest.blocks[0]?.number;
}

export async function readTree(atBlock?: number) {
  if (!deployment || deployment.chainId !== hederaTestnet.id) throw Error("Missing testnet deployment");
  const address = getAddress(deployment.diamond);
  const rpc = createPublicClient({
    chain: hederaTestnet,
    transport: http(process.env.HEDERA_RPC_URL || "https://testnet.hashio.io/api"),
  });
  const block = atBlock ?? await latestConsensusBlock();
  if (block === undefined || !Number.isSafeInteger(block) || block < 0) throw Error("Missing consensus block");
  const blockNumber = BigInt(block);
  const contract = { abi: heirloanAbi, address, blockNumber } as const;
  const [totals, roots] = await Promise.all([
    rpc.readContract({ ...contract, functionName: "totals" }),
    allAccounts(cursor => rpc.readContract({ ...contract, functionName: "seeds", args: [cursor, 64n] })),
  ]);
  const seen = new Set<Address>();
  async function visit(user: Address): Promise<CreditRow[]> {
    const canonical = getAddress(user);
    if (seen.has(canonical)) throw Error("Duplicate account in credit tree");
    seen.add(canonical);
    const [account, children] = await Promise.all([
      rpc.readContract({ ...contract, functionName: "account", args: [user] }),
      allAccounts(cursor => rpc.readContract({ ...contract, functionName: "children", args: [user, cursor, 64n] })),
    ]);
    const rows: CreditRow[] = [{ address: user, ...account }];
    for (let i = 0; i < children.length; i += 4) {
      const descendants = await Promise.all(children.slice(i, i + 4).map(visit));
      rows.push(...descendants.flat());
    }
    return rows;
  }
  const rows: CreditRow[] = [];
  for (const root of roots) rows.push(...await visit(root));
  if (rows.reduce((sum, row) => sum + row.limit, 0n) !== totals[0] + totals[1]) {
    throw Error("Credit limits differ from seed capital plus earned credit");
  }
  return { rows, totals, blockNumber, address };
}
