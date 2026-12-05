// Verify live bytecode and the complete selector table at a single Hedera testnet block.
import { join } from "node:path";
import { createPublicClient, http, keccak256, type Address, type Hex } from "viem";
import { deployment, heirloanAbi } from "../web/generated/heirloan";

const s1: Address = "0x9a98B81Fbf4ce94A78f74f1A1987F0182367800E";
const admin: Address = "0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd";
const originalDiamondTx: Hex = "0x95dde7fd21035ff3c383c5846dca89775511edbb1c1cdebe86caa20001cc05c6";
const originalLoans = {
  address: "0xa399e7d02677b771126128863658e54f6116f4a3",
  creationTx: "0xb3bc1d3fff9b5e77335c713d19efcf92d99f7f7caa8d9e76beb08b96f2f2b6e0",
  runtimeHash: "0xce33d74acf99bfedb8f3d7df66cda014d3f29edb9a14481d8ed39a968e6f4b7b",
} as const;

const client = createPublicClient({transport:http(process.env.HEDERA_RPC_URL || "https://testnet.hashio.io/api",{batch:{batchSize:5}})});
if (!deployment || await client.getChainId() !== 296) throw new Error("Recorded product on chain 296 required");
const asDeployed = Bun.argv.slice(2);
if (asDeployed.length && (asDeployed.length !== 2 || asDeployed[0] !== "--broadcast")) throw new Error("Usage: verify-deployment.ts [--broadcast run.json]");
const broadcastPath = asDeployed[1];
const broadcast = broadcastPath ? await Bun.file(broadcastPath).json() : undefined;
if (broadcast && (broadcast.chain !== 296 || broadcast.returns?.diamond_?.value.toLowerCase() !== deployment.diamond.toLowerCase())) throw new Error("Wrong broadcast");
let blockNumber: bigint;
if (broadcast) {
  const recorded = broadcast.transactions as {hash: Hex; contractAddress: Address | null; contractName: string | null}[];
  if (!recorded.some(tx => tx.hash === originalDiamondTx) || !recorded.some(tx =>
    tx.hash === originalLoans.creationTx && tx.contractName === "Loans" && tx.contractAddress?.toLowerCase() === originalLoans.address
  )) throw new Error("Expected original Heirloan deployment transactions");
  const receipt = await client.getTransactionReceipt({hash:originalDiamondTx});
  if (receipt.status !== "success") throw new Error("Original Diamond creation failed");
  blockNumber = receipt.blockNumber;
} else {
  blockNumber = await client.getBlockNumber();
}
const proxy = {address:deployment.diamond, abi:heirloanAbi, blockNumber};
const facets = await client.readContract({...proxy,functionName:"facets"});
const contracts = ["DiamondLoupeFacet","HeirloanAccess","AccessControlDiamondCut","ERC165Facet","SeedVault","CreditTreeFacet","Loans"];
if (facets.length !== contracts.length) throw new Error("Unexpected number of live facets");
let count=0;
for (const contract of contracts) {
  const artifact = await Bun.file(join(import.meta.dir,"..","out",contract+".sol",contract+".json")).json();
  const identifiers = artifact.methodIdentifiers as Record<string,string>;
  const expected = Object.entries(identifiers).filter(([name])=>name !== "exportSelectors()").map(([,id])=>"0x"+id).sort();
  const found = facets.filter(f => f.functionSelectors.length === expected.length && [...f.functionSelectors].sort().every((id,i)=>id===expected[i]));
  const [facet] = found;
  if (found.length !== 1 || !facet) throw new Error("Incorrect routing for "+contract);
  const address = facet.facetAddress;
  const routes = await Promise.all(facet.functionSelectors.map(selector =>
    client.readContract({...proxy,functionName:"facetAddress",args:[selector]})));
  if (routes.some(route=>route.toLowerCase()!==address.toLowerCase())) throw new Error("Incorrect selector target for "+contract);
  const code = await client.getCode({address,blockNumber});
  if (!code) throw new Error("No deployed bytecode for "+contract);
  const actualHash = keccak256(code);
  const historicalLoans = Boolean(broadcast) && contract === "Loans";
  if (historicalLoans && address.toLowerCase() !== originalLoans.address) throw new Error("Unexpected original Loans address");
  const expectedHash = historicalLoans ? originalLoans.runtimeHash : keccak256(artifact.deployedBytecode.object as Hex);
  if (actualHash !== expectedHash) throw new Error("Unexpected reviewed runtime for " + contract);
  if (contract==="HeirloanAccess" || contract==="DiamondLoupeFacet") {
    const original = await client.readContract({...proxy,address:s1,functionName:"facetAddress",args:[(contract==="HeirloanAccess" ? "0x91d14854" : "0x7a0ed627")]});
    if (original.toLowerCase()!==address.toLowerCase()) throw new Error("Incorrect S1 reference for "+contract);
  }
  count+=expected.length;
  console.log(contract,address,expected.length,historicalLoans ? "pinned original Loans runtime" : "local artifact");
}
const hasAdmin = await client.readContract({...proxy,functionName:"hasRole",args:["0x"+"0".repeat(64) as Hex,admin]});
const asset = await client.readContract({...proxy,functionName:"asset"});
if (!hasAdmin || BigInt(asset)!==429274n) throw new Error("Unexpected admin or asset");
console.log(JSON.stringify({diamond:proxy.address,blockNumber:String(blockNumber),selectors:count,admin,asset}));
