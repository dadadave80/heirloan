import { createPublicClient, http, type Transport } from "viem";
import { hederaTestnet } from "viem/chains";

export async function verifyNetwork(transport: Transport) {
  const client = createPublicClient({ chain: hederaTestnet, transport });
  const chainId = await client.getChainId();
  if (chainId !== hederaTestnet.id) {
    throw new Error(`Expected Hedera testnet chain ${hederaTestnet.id}, received ${chainId}`);
  }
  return chainId;
}

if (import.meta.main) {
  try {
    const chainId = await verifyNetwork(http(process.env.HEDERA_RPC_URL));
    console.log(`Connected to Hedera testnet (chain ${chainId})`);
  } catch {
    // Transport errors can include credentials embedded in the RPC URL.
    console.error("Could not verify Hedera testnet. Check the network and HEDERA_RPC_URL.");
    process.exitCode = 1;
  }
}
