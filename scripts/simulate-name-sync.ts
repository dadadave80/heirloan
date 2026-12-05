// Integration and gas measurement on a loopback Anvil fork. All writes require both runtime guards.
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  formatGwei,
  getAddress,
  http,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  registry,
  projectOwner,
  recordRoles,
} from "../agent/src/name-sync/registry";
import { recordCalls, setters } from "../agent/src/identity/publish-records";
import { consentData } from "../agent/src/identity/records";
import { readAgentIdentity } from "../agent/src/identity/live";
const local = new URL(process.argv[2] ?? "http://127.0.0.1:19577");
if (local.protocol !== "http:" || local.hostname !== "127.0.0.1")
  throw Error("Local Anvil fork required");
const localRead = createPublicClient({
  chain: sepolia,
  transport: http(local.href),
});
if (
  !(await localRead.request({ method: "web3_clientVersion" }))
    .toLowerCase()
    .includes("anvil") ||
  (await localRead.getChainId()) !== 11155111
)
  throw Error("Local Sepolia fork required");
const op = getAddress("0x000000000000000000000000000000000000bEEF");
const testAccount = privateKeyToAccount(toHex(12345, { size: 32 }));
const parent = process.argv.includes("--include-applicant")
  ? "applicant.seed.heirloan.eth"
  : "seed.heirloan.eth";
const name = "agent-11739999." + parent;
const ens = await registry(local.href);
async function control(method: string, params: unknown[]) {
  const r = await fetch(local.href, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await r.json()) as { error?: { message: string } };
  if (body.error) throw Error(body.error.message);
}
for (const address of [op, projectOwner]) {
  await control("anvil_impersonateAccount", [address]);
  await control("anvil_setBalance", [address, toHex(10n ** 18n)]);
}
const gas: { purpose: string; signer: string; units: bigint }[] = [];
async function send(
  address: Address,
  intent: { purpose: string; to: Address; data: Hex },
) {
  const wallet = createWalletClient({
    account: address,
    chain: sepolia,
    transport: http(local.href),
  });
  await localRead.call({ account: address, to: intent.to, data: intent.data });
  const hash = await wallet.sendTransaction({
    to: intent.to,
    data: intent.data,
  });
  const r = await localRead.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw Error(intent.purpose + " reverted");
  gas.push({
    purpose: intent.purpose,
    signer: address === op ? "operator" : "owner",
    units: r.gasUsed,
  });
}
const bootstrap = await ens.bootstrap(
  op,
  process.argv.includes("--include-applicant"),
);
if (bootstrap.operations.length < 2)
  throw Error("Expected a clean fork with a new operator");
for (const intent of bootstrap.operations) await send(projectOwner, intent);
if (
  (await ens.roleBitmap(bootstrap.ownedResolver, op)) !== recordRoles ||
  (await ens.roleBitmap(bootstrap.seedRegistry, op)) !== 1n
)
  throw Error("Scoped roles differ");
for (const purpose of ["deploy-child-registry", "register-child"]) {
  const intent = await ens.create(name, parent, op, bootstrap.ownedResolver);
  if (intent.purpose !== purpose) throw Error("Unexpected registrar operation");
  await send(op, intent);
}
const entry = await ens.walk(name);
if (
  entry.state.latestOwner !== projectOwner ||
  (await ens.resolver(name)) !== bootstrap.ownedResolver
)
  throw Error("Nested name linkage mismatch");
const expiresAt = (await localRead.getBlock()).timestamp + 30n * 86400n;
const signature = await testAccount.signTypedData(
  consentData(name, testAccount.address, expiresAt),
);
const calls = recordCalls({
  name,
  account: testAccount.address,
  owner: projectOwner,
  paymentAddress: testAccount.address,
  context: "Hedera testnet credit account sponsored under " + parent,
  webEndpoint:
    "https://heirloan.vercel.app/#account-" + testAccount.address.toLowerCase(),
  expiresAt,
  signature,
});
await send(op, {
  purpose: "publish-records",
  to: bootstrap.ownedResolver,
  data: encodeFunctionData({
    abi: setters,
    functionName: "multicall",
    args: [[...calls.standard, ...calls.data]],
  }),
});
const identity = await readAgentIdentity(name, {
  sepoliaRpc: local.href,
  universalResolver: ens.universal,
});
if (
  identity.account !== testAccount.address ||
  identity.expiresAt !== expiresAt
)
  throw Error("Nested name signature readback failed");
const outside = await ens.walk("seed.heirloan.eth");
const grant = parseAbi([
  "function grantRootRoles(uint256 roleBitmap,address account) returns(bool)",
]);
for (const target of [
  outside.address,
  bootstrap.seedRegistry,
  bootstrap.ownedResolver,
]) {
  let denied = false;
  try {
    await localRead.call({
      account: op,
      to: target,
      data: encodeFunctionData({
        abi: grant,
        functionName: "grantRootRoles",
        args: [1n, op],
      }),
    });
  } catch (e) {
    if (!(e instanceof Error) || !e.message.toLowerCase().includes("revert"))
      throw e;
    denied = true;
  }
  if (!denied)
    throw Error("Operator unexpectedly has role-administration authority");
}
const live = createPublicClient({
  chain: sepolia,
  transport: http("https://ethereum-sepolia-rpc.publicnode.com"),
});
const price = await live.estimateFeesPerGas(),
  block = await live.getBlock();
const budget = (signer: string) =>
  gas.filter((g) => g.signer === signer).reduce((n, g) => n + g.units, 0n);
const out = {
  gas,
  ownerGas: budget("owner"),
  operatorGas: budget("operator"),
  fundingTransferGas: 21000,
  liveFeeBlock: block.number,
  liveMaxFeeGwei: formatGwei(price.maxFeePerGas),
  projectedOwnerEth: formatEther(
    (budget("owner") + 21000n) * price.maxFeePerGas,
  ),
  projectedOperatorEth: formatEther(budget("operator") * price.maxFeePerGas),
  readback: identity.name,
  roles: {
    seedRegistry: "1",
    dedicatedResolver: "0x" + recordRoles.toString(16),
  },
};
console.log(
  JSON.stringify(out, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2),
);
