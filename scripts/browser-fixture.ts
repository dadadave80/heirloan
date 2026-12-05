import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  erc20Abi,
  getAddress,
  http,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { heirloanAbi } from "../web/generated/heirloan";

const root = join(import.meta.dir, "..");
const rpcArgument = Bun.argv[2];
assert(rpcArgument, "Pass the loopback Anvil RPC URL");
const url = new URL(rpcArgument);
assert(url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port);
const rpc = url.origin;
const transport = http(rpc);
const client = createPublicClient({ chain: hederaTestnet, transport });
const anvil = createTestClient({ mode: "anvil", chain: hederaTestnet, transport });
const [admin, borrower] = await createWalletClient({ transport }).getAddresses();
assert(admin && borrower);
assert.equal(await client.getChainId(), 296);
assert.equal(await client.getBlockNumber(), 0n, "Use a fresh local Anvil node");
const wallet = createWalletClient({ account: admin, chain: hederaTestnet, transport });

const factory = "0xB4706aAf35D64Cc2ab9e67daAC1cad94101280a2";
const s1 = "0x9a98B81Fbf4ce94A78f74f1A1987F0182367800E";
const asset = getAddress("0x0000000000000000000000000000000000068cda");
const hts = "0x0000000000000000000000000000000000000167";
const hss = "0x000000000000000000000000000000000000016b";
const salt = keccak256(toHex("Heirloan product v1"));
const issueAbi = parseAbi(["function issue(address,uint256)"]);

async function artifact(file: string, name: string) {
  return JSON.parse(await readFile(join(root, "out", file + ".sol", name + ".json"), "utf8")) as {
    abi: Abi;
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
  };
}

function forge(args: string[], env = process.env) {
  const result = Bun.spawnSync(["forge", ...args], {
    cwd: root,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw Error(`forge ${args[0]} failed\n${result.stdout}\n${result.stderr}`);
  }
}

async function mined(hash: Hash) {
  const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 50 });
  assert.equal(receipt.status, "success", hash);
  return receipt;
}

async function deploy(file: string, name: string, args: readonly unknown[] = []) {
  const { abi, bytecode } = await artifact(file, name);
  const { contractAddress } = await mined(await wallet.deployContract({ abi, bytecode: bytecode.object, args }));
  assert(contractAddress);
  return contractAddress;
}

async function installRuntime(address: Address, deployedAt: Address) {
  const bytecode = await client.getCode({ address: deployedAt });
  assert(bytecode);
  await anvil.setCode({ address, bytecode });
}

forge(["build", "--offline"]);
const registry = await deploy("LatticeRegistry", "LatticeRegistry", [admin]);
await installRuntime(factory, await deploy("LatticeFactory", "LatticeFactory", [registry, zeroAddress, zeroAddress]));
const loupe = await deploy("DiamondLoupeFacet", "DiamondLoupeFacet");
const access = await deploy("HeirloanAccess", "HeirloanAccess");
await installRuntime(s1, await deploy("ProductDiamondFixture", "S1Reference", [loupe, access, admin]));
for (const [address, file, name] of [
  [asset, "ProductDiamondFixture", "TestUSDC"],
  [hts, "SeedVault.t", "VaultTestHTS"],
  [hss, "BrowserScheduleFixtures", "BrowserTestHSS"],
] as const) {
  await anvil.setCode({ address, bytecode: (await artifact(file, name)).deployedBytecode.object });
}

const diamond = await client.readContract({
  address: factory,
  abi: parseAbi(["function predict(address,bytes32) view returns (address)"]),
  functionName: "predict",
  args: [admin, salt],
});
const broadcast = await mkdtemp(join(tmpdir(), "heirloan-e2e-broadcast-"));
try {
  forge([
    "script", "script/DeployHeirloan.s.sol:DeployHeirloan",
    "--sig", "run(address)", admin, "--rpc-url", rpc, "--sender", admin, "--broadcast", "--unlocked", "--offline",
  ], {
    ...process.env,
    FOUNDRY_BROADCAST: broadcast,
    FOUNDRY_CACHE_PATH: join(broadcast, "cache"),
    HEIRLOAN_FORK_MOCK_HTS: "false",
  });
} finally {
  await rm(broadcast, { recursive: true });
}

const product = { address: diamond, abi: heirloanAbi } as const;
const expiry = (await client.getBlock()).timestamp + 3600n;
const applicationId = keccak256(toHex("Heirloan browser application"));
const consent = await wallet.signTypedData({
  account: borrower,
  domain: { name: "Heirloan", version: "1", chainId: 296, verifyingContract: diamond },
  primaryType: "Sponsorship",
  types: {
    Sponsorship: [
      { name: "sponsor", type: "address" },
      { name: "child", type: "address" },
      { name: "applicationId", type: "bytes32" },
      { name: "expiry", type: "uint64" },
    ],
  },
  message: { sponsor: admin, child: borrower, applicationId, expiry },
});
await mined(await wallet.writeContract({ ...product, functionName: "setSeed", args: [admin, true] }));
await mined(await wallet.writeContract({ ...product, functionName: "configureLimits", args: [100_000n, 100_000n, 100_000n, 86_400n] }));
await mined(await wallet.writeContract({ ...product, functionName: "configureSchedule", args: [8n, 900_000n, 300_000_000n] }));
await mined(await wallet.writeContract({ ...product, functionName: "setPremiumTreasury", args: [admin] }));
await mined(await wallet.writeContract({ address: asset, abi: issueAbi, functionName: "issue", args: [admin, 100_000n] }));
await mined(await wallet.writeContract({ address: asset, abi: issueAbi, functionName: "issue", args: [borrower, 100n] }));
await mined(await wallet.writeContract({ address: asset, abi: erc20Abi, functionName: "approve", args: [diamond, 100_000n] }));
await mined(await wallet.writeContract({ ...product, functionName: "deposit", args: [100_000n, admin] }));
await mined(await wallet.writeContract({ ...product, functionName: "sponsor", args: [borrower, 50_000n, applicationId, expiry, consent] }));
await mined(await wallet.writeContract({ ...product, functionName: "offer", args: [borrower, 10_000n, 3600n, 100n, expiry, applicationId] }));
await mined(await wallet.writeContract({ ...product, functionName: "fundSchedule", args: [1n], value: 300_000_000n }));

const offer = await client.readContract({ ...product, functionName: "offerTerms", args: [1n] });
assert.equal(getAddress(offer.borrower), getAddress(borrower));
assert.equal(getAddress(offer.funder), getAddress(admin));
assert.equal(offer.loanId, 0n);
assert.equal(offer.principal, 10_000n);
assert.equal(offer.interest, 100n);
console.log(JSON.stringify({ diamond, borrower, offerId: 1, asset }));
