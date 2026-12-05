import {
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { normalize, packetToBytes, namehash } from "viem/ens";
import {
  discoverIdentity,
  hederaCoinType,
  type IdentityReader,
} from "./records";

export type IdentityOptions = {
  sepoliaRpc?: string;
  hederaRpc?: string;
  universalResolver?: Address;
};
export const catalogUrl = "https://docs.ens.domains/learn/deployments/";
export const resolverAbi = parseAbi([
  "function resolve(bytes name,bytes data) view returns(bytes result,address resolver)",
  "function data(bytes32 node,string key) view returns(bytes)",
  "function text(bytes32 node,string key) view returns(string)",
  "function addr(bytes32 node,uint256 coinType) view returns(bytes)",
  "function isValidSignature(bytes32 digest,bytes signature) view returns(bytes4)",
]);

export function catalogResolver(html: string) {
  const rows = [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)]
    .map((r) => r[0])
    .filter((row) =>
      /github\.com\/ensdomains\/contracts-v2\/blob\/[0-9a-f]{40}\/contracts\/deployments\/sepolia\/UpgradableUniversalResolverProxy\.json"/.test(
        row,
      ),
    );
  if (rows.length !== 1)
    throw Error("Expected one official Sepolia Universal Resolver");
  const address = rows[0]!.match(/>(0x[0-9a-fA-F]{40})<\/td>/)?.[1];
  if (!address || getAddress(address) === zeroAddress)
    throw Error("Missing Universal Resolver address");
  return getAddress(address);
}

export async function officialResolver() {
  const response = await fetch(catalogUrl, {
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error("ENS deployment catalog unavailable");
  return catalogResolver(await response.text());
}

export async function identitySnapshot(
  input: string,
  options: IdentityOptions = {},
) {
  const name = normalize(input),
    node = namehash(name),
    dns = toHex(packetToBytes(name));
  // These agents publish on-chain resolver records. No applicant-controlled CCIP-Read URLs are fetched.
  const ens = createPublicClient({
    chain: sepolia,
    ccipRead: false,
    transport: http(
      options.sepoliaRpc ?? "https://ethereum-sepolia-rpc.publicnode.com",
    ),
  });
  const hedera = createPublicClient({
    chain: hederaTestnet,
    ccipRead: false,
    transport: http(options.hederaRpc ?? "https://testnet.hashio.io/api"),
  });
  const [ensChain, accountChain, ensBlock, hederaBlock, universalResolver] =
    await Promise.all([
      ens.getChainId(),
      hedera.getChainId(),
      ens.getBlockNumber(),
      hedera.getBlockNumber(),
      options.universalResolver ?? officialResolver(),
    ]);
  if (ensChain !== sepolia.id || accountChain !== hederaTestnet.id)
    throw Error("Expected Sepolia and Hedera testnet");
  async function resolve(calldata: Hex) {
    const [result, resolver] = await ens.readContract({
      address: universalResolver,
      abi: resolverAbi,
      functionName: "resolve",
      args: [dns, calldata],
      blockNumber: ensBlock,
    });
    if (resolver === zeroAddress) throw Error("No resolver for ENS name");
    return result;
  }
  const reader: IdentityReader = {
    now: BigInt(Math.floor(Date.now() / 1000)),
    text: async (key) =>
      decodeFunctionResult({
        abi: resolverAbi,
        functionName: "text",
        data: await resolve(
          encodeFunctionData({
            abi: resolverAbi,
            functionName: "text",
            args: [node, key],
          }),
        ),
      }),
    data: async (key) =>
      decodeFunctionResult({
        abi: resolverAbi,
        functionName: "data",
        data: await resolve(
          encodeFunctionData({
            abi: resolverAbi,
            functionName: "data",
            args: [node, key],
          }),
        ),
      }),
    paymentAddress: async () => {
      const bytes = decodeFunctionResult({
        abi: resolverAbi,
        functionName: "addr",
        data: await resolve(
          encodeFunctionData({
            abi: resolverAbi,
            functionName: "addr",
            args: [node, hederaCoinType],
          }),
        ),
      });
      return bytes === "0x" ? null : getAddress(bytes);
    },
    hasCode: async (account) => {
      const code = await hedera.getCode({
        address: account,
        blockNumber: hederaBlock,
      });
      return code !== undefined && code !== "0x";
    },
    validContractSignature: async (account, digest, signature) =>
      (await hedera.readContract({
        address: account,
        abi: resolverAbi,
        functionName: "isValidSignature",
        args: [digest, signature],
        blockNumber: hederaBlock,
      })) === "0x1626ba7e",
  };
  return { reader, ensBlock, hederaBlock, universalResolver };
}

export async function readAgentIdentity(
  name: string,
  options: IdentityOptions = {},
) {
  const { reader, ensBlock, hederaBlock } = await identitySnapshot(
    name,
    options,
  );
  return { ...(await discoverIdentity(name, reader)), ensBlock, hederaBlock };
}
