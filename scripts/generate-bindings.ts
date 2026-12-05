// Run after forge build; pass --record <Foundry broadcast.json> after live confirmation.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeAbiParameters, getAddress, isAddress, isHash, keccak256, stringToHex, type Abi, type Address, type Hash } from "viem";

const root = join(import.meta.dir, "..");
const generated = join(root, "web/generated");
const contracts = ["SeedVault", "CreditTreeFacet", "Loans", "AccessControl", "AccessControlDiamondCut", "ERC165Facet", "DiamondLoupeFacet"];
const factory = "0xb4706aaf35d64cc2ab9e67daac1cad94101280a2";
const salt = keccak256(stringToHex("Heirloan product v1"));
const cut = keccak256(stringToHex("DiamondCut((address,uint8,bytes4[])[],address,bytes)"));
const deployed = keccak256(stringToHex("DiamondDeployed(address,address,bytes32,bytes32,address)"));

type JsonRecord = Record<string, unknown>;
type Deployment = { chainId: 296; diamond: Address; blockNumber: string; transactionHash: Hash };

function object(value: unknown): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as JsonRecord;
}

export function deploymentFromBroadcast(value: unknown, expectedSelectors: Set<string>): Deployment {
  const run = object(value);
  if (run.chain !== 296 || !Array.isArray(run.receipts) || !run.receipts.length ||
      !Array.isArray(run.transactions) || !Array.isArray(run.pending) || run.pending.length) {
    throw new Error("Expected a completed Hedera testnet broadcast");
  }
  const diamond = object(object(run.returns).diamond_).value;
  if (typeof diamond !== "string" || !isAddress(diamond)) throw new Error("Invalid returned Diamond");
  const receipts = run.receipts.map(object);
  const transactions = run.transactions.map(object);
  for (const tx of transactions) {
    if (typeof tx.hash !== "string" || !isHash(tx.hash) ||
        !receipts.some(r => r.transactionHash === tx.hash && r.status === "0x1")) {
      throw new Error("A broadcast transaction lacks a successful receipt");
    }
  }
  for (const receipt of receipts) {
    if (typeof receipt.to !== "string" || receipt.to.toLowerCase() !== factory || receipt.status !== "0x1" ||
        !Array.isArray(receipt.logs) || typeof receipt.from !== "string" || !isAddress(receipt.from)) continue;
    const encodedAddress = (address: string) => "0x" + address.toLowerCase().slice(2).padStart(64, "0");
    const match = receipt.logs.map(object).some(log =>
      log.address === receipt.to && log.transactionHash === receipt.transactionHash && log.removed === false &&
      Array.isArray(log.topics) && log.topics.length === 4 && log.topics[0] === deployed &&
      log.topics[1] === encodedAddress(diamond) && log.topics[2] === encodedAddress(String(receipt.from)) &&
      typeof log.data === "string" && log.data.length === 130 && log.data.startsWith(salt));
    if (!match) continue;
    if (typeof receipt.transactionHash !== "string" || !isHash(receipt.transactionHash) ||
        !transactions.some(tx => tx.hash === receipt.transactionHash && typeof tx.function === "string" && tx.function.startsWith("deployStrict(")) ||
        typeof receipt.blockNumber !== "string" || !/^0x[0-9a-f]+$/i.test(receipt.blockNumber)) {
      throw new Error("Invalid deployment receipt");
    }
    const logs = receipt.logs.map(object);
    const cutLog = logs.find(log => typeof log.address === "string" && log.address.toLowerCase() === diamond.toLowerCase() &&
      log.transactionHash === receipt.transactionHash && log.removed === false && Array.isArray(log.topics) && log.topics[0] === cut);
    if (typeof cutLog?.data !== "string" || !cutLog.data.startsWith("0x")) throw new Error("Missing initial DiamondCut");
    const [facets] = decodeAbiParameters([
      { type: "tuple[]", components: [{name:"facet",type:"address"},{name:"action",type:"uint8"},{name:"selectors",type:"bytes4[]"}] },
      { type: "address" }, { type: "bytes" }
    ], cutLog.data as `0x${string}`);
    const installed = facets.flatMap(facet => {
      if (facet.action !== 0) throw new Error("Unexpected initial cut action");
      return facet.selectors;
    });
    if (!expectedSelectors.size || installed.length !== expectedSelectors.size || new Set(installed).size !== installed.length ||
        installed.some(selector => !expectedSelectors.has(selector))) throw new Error("Installed selectors differ from the compiled facets");
    return {chainId:296, diamond:getAddress(diamond), blockNumber:BigInt(receipt.blockNumber).toString(), transactionHash:receipt.transactionHash};
  }
  throw new Error("No matching product creation event from the S1 factory");
}

async function main() {
  const args = Bun.argv.slice(2);
  const check = args.length === 1 && args[0] === "--check";
  const broadcastPath = args[0] === "--record" ? args[1] : undefined;
  if (args.length && !check && (args.length !== 2 || !broadcastPath)) throw new Error("Usage: bun scripts/generate-bindings.ts [--check | --record broadcast.json]");
  const abi = new Map<string,string>();
  const selectors = new Set<string>();
  for (const contract of contracts) {
    const artifact = await Bun.file(join(root, "out", contract+".sol", contract+".json")).json();
    for (const [signature, selector] of Object.entries(artifact.methodIdentifiers as Record<string,string>)) {
      if (signature !== "exportSelectors()") selectors.add("0x"+selector);
    }
    for (const item of artifact.abi as Abi) {
      if (!("name" in item) || item.name === "exportSelectors") continue;
      const key = item.type + ":" + item.name + "(" + item.inputs.map(input => input.type).join(",") + ")";
      if (!abi.has(key)) abi.set(key, JSON.stringify(item));
    }
  }
  const sorted = [...abi.keys()].sort().map(key => "  "+abi.get(key)+",").join("\n");
  const payer = await Bun.file(join(root, "out", "LoanPayer.sol", "LoanPayer.json")).json();
  const payerAbi = (payer.abi as Abi).map(item => "  "+JSON.stringify(item)+",").join("\n");
  const source = `// Generated from Foundry artifacts and the recorded factory receipt.
import manifest from "./deployment.json";
import type { Address, Hash } from "viem";

export type Deployment = { chainId: 296; diamond: Address; blockNumber: string; transactionHash: Hash };
export const deployment = manifest as Deployment | null;
export const heirloanAbi = [
${sorted}
] as const;
export const loanPayerAbi = [
${payerAbi}
] as const;
`;
  const bindingsPath = join(generated, "heirloan.ts");
  if (check) {
    if (await readFile(bindingsPath, "utf8") !== source) {
      throw new Error("Contract bindings changed. Run bun scripts/generate-bindings.ts and review the diff.");
    }
    return;
  }
  const record = broadcastPath ? deploymentFromBroadcast(JSON.parse(await readFile(broadcastPath, "utf8")), selectors) : undefined;
  await mkdir(generated,{recursive:true});
  await writeFile(bindingsPath, source);
  const manifestPath = join(generated,"deployment.json");
  if (record !== undefined) await writeFile(manifestPath,JSON.stringify(record,null,2)+"\n");
  else if (!(await Bun.file(manifestPath).exists())) await writeFile(manifestPath,"null\n");
}

if (import.meta.main) await main();
