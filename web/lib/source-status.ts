import { createPublicClient, http } from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { readAgentIdentity } from "../../agent/src/identity/live";
import { discoverService, seedName } from "../../agent/src/identity/service";
import { deployment, heirloanAbi } from "../generated/heirloan";

export function freshness(timestamp: number, now: number) {
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > now)
    throw Error("Invalid source timestamp");
  return now - timestamp > 300 ? "Stale" : "Fresh";
}

type Evidence = { timestamp: number; block?: string };
const mirror =
  "https://testnet.mirrornode.hedera.com/api/v1/blocks?limit=1&order=desc";

export async function sourceStatus() {
  const seed = readAgentIdentity(seedName);
  async function source(
    name: string,
    href: string,
    read: () => Promise<Evidence>,
  ) {
    try {
      const evidence = await read();
      const status = freshness(
        evidence.timestamp,
        Math.floor(Date.now() / 1000),
      );
      return { name, href, status, evidence };
    } catch {
      return { name, href, status: "Unavailable" as const, evidence: null };
    }
  }
  return Promise.all([
    source("Hedera Mirror Node", mirror, async () => {
      const response = await fetch(mirror, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw Error("Mirror unavailable");
      const block = (await response.json()).blocks?.[0];
      if (
        !Number.isSafeInteger(block?.number) ||
        block.number < 1 ||
        !/^\d+\.\d{9}$/.test(block.timestamp?.to)
      )
        throw Error("Invalid consensus block");
      return {
        timestamp: Number(block.timestamp.to.split(".")[0]),
        block: String(block.number),
      };
    }),
    source(
      "Hedera EVM",
      deployment
        ? "https://hashscan.io/testnet/contract/" + deployment.diamond
        : "https://hashscan.io/testnet",
      async () => {
        if (!deployment) throw Error("Missing deployment");
        const rpc = createPublicClient({
          chain: hederaTestnet,
          transport: http(
            process.env.HEDERA_RPC_URL || "https://testnet.hashio.io/api",
            { retryCount: 0, timeout: 8000 },
          ),
        });
        const [chain, block] = await Promise.all([
          rpc.getChainId(),
          rpc.getBlock(),
        ]);
        if (chain !== deployment.chainId) throw Error("Wrong network");
        await rpc.readContract({
          address: deployment.diamond,
          abi: heirloanAbi,
          functionName: "totals",
          blockNumber: block.number,
        });
        return {
          timestamp: Number(block.timestamp),
          block: String(block.number),
        };
      },
    ),
    source("Sepolia ENS", "/names", async () => {
      const identity = await seed;
      const rpc = createPublicClient({
        chain: sepolia,
        transport: http("https://ethereum-sepolia-rpc.publicnode.com", {
          retryCount: 0,
          timeout: 8000,
        }),
      });
      const block = await rpc.getBlock({ blockNumber: identity.ensBlock });
      return {
        timestamp: Number(block.timestamp),
        block: String(block.number),
      };
    }),
    source("Underwriter service", "/apply", async () => {
      await discoverService(seedName, () => seed);
      return { timestamp: Math.floor(Date.now() / 1000) };
    }),
  ]);
}
