// Runs once per recorded product Diamond. The private journal contains public transaction hashes and demo settings, never raw signatures.
import { link, mkdir, open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  Interface,
  Wallet,
  ZeroAddress,
  ZeroHash,
  getAddress,
  id,
  keccak256,
  toQuantity,
  type Result,
} from "ethers";
import { deployment, heirloanAbi } from "../web/generated/heirloan";

const ROOT = join(import.meta.dir, "..");
const RPC = process.env.HEDERA_RPC_URL || "https://testnet.hashio.io/api";
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const ADMIN = getAddress("0xc46a896cbf32ba3212ebe12108345f30ac0a0efd");
const SEED = getAddress("0x27948195325941d2cb528c075338335edf02c79c");
const BUYER = getAddress("0x81529584971717651ff63780c13287a8dc49873a");
const USDC = getAddress("0x0000000000000000000000000000000000068cda");
const FACTORY = getAddress("0xb4706aaf35d64cc2ab9e67daac1cad94101280a2");
const HBAR = 10n ** 18n;
const DEPOSIT = 990000n,
  PRINCIPAL = 10000n,
  FEE = 1000n;
export const RESERVE = 300000000n;
const protocol = new Interface(heirloanAbi);
const token = new Interface([
  "function balanceOf(address) view returns(uint256)",
  "function allowance(address,address) view returns(uint256)",
  "function approve(address,uint256) returns(bool)",
  "function transfer(address,uint256) returns(bool)",
]);
type RpcReceipt = {
  status: string;
  transactionHash: string;
  blockNumber: string;
  gasUsed: string;
  from: string;
  to: string;
  logs: { address: string; topics: string[]; data: string }[];
};
type NativeTx = {
  result: string;
  charged_tx_fee: number;
  consensus_timestamp: string;
  transaction_id: string;
};
type Signer = Awaited<ReturnType<typeof Wallet.fromEncryptedJson>>;
type Plan = {
  chain: number;
  diamond: string;
  creation: string;
  seed: string;
  borrower: string;
  gasFundingWei: string;
  initialBorrowerWei: string;
  expiry: number;
};
type Evidence = {
  step: string;
  hash: string;
  consensus: string;
  gas: string;
  feeTinybar: number;
  transactionId: string;
  url: string;
};

function requireThat(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
function same(a: string, b: string) {
  return getAddress(a) === getAddress(b);
}
const json = (x: unknown) =>
  JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
export function rpcValue(tinybars: bigint) {
  return tinybars * 10n ** 10n;
}
export function gasTopup(balance: bigint) {
  const need = 8n * HBAR - balance;
  return need <= 0n ? 0n : need > 4n * HBAR ? 4n * HBAR : need;
}
export function borrowGasShortfall(estimate: bigint, price: bigint, available: bigint) {
  const padded = estimate * 5n / 4n + 30000n;
  const origination = padded > 2650000n ? padded : 2650000n;
  const required = (origination + 275000n) * price;
  const unit = rpcValue(1n);
  const missing = required > available ? ((required - available + unit - 1n) / unit) * unit : 0n;
  requireThat(missing <= 3n * HBAR, "Borrow and repayment gas exceed the in-house supplement cap");
  return missing;
}
export function assertFresh(
  totals: readonly bigint[],
  seed: bigint,
  buyer: bigint,
  seedAllowance: bigint,
  buyerAllowance: bigint,
) {
  requireThat(
    totals.length === 5 &&
      totals.every((x) => x === 0n) &&
      seed === 1000000n &&
      buyer === 0n &&
      seedAllowance === 0n &&
      buyerAllowance === 0n,
    "Initial cash, capacity or allowance changed. Recover the existing journal before any write.",
  );
}
async function readOptional<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}

// Publish a fully flushed record without overwriting a concurrent winner.
async function createRecord(file: string, data: unknown) {
  const tmp = file + "." + crypto.randomUUID() + ".tmp";
  const f = await open(tmp, "wx", 0o600);
  try {
    await f.writeFile(json(data));
    await f.sync();
    await f.close();
    try {
      await link(tmp, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    }
    const dir = await open(join(file, ".."), "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
    return true;
  } finally {
    await f.close();
    await unlink(tmp);
  }
}
export async function sendOnce(
  dir: string,
  step: string,
  sign: () => Promise<string>,
  broadcast: (raw: string) => Promise<string>,
): Promise<string> {
  requireThat(/^[a-z-]+$/.test(step), "Invalid journal step");
  const path = join(dir, step + ".json");
  const existing = await readOptional<{ hash: string }>(path);
  if (existing) {
    requireThat(
      /^0x[0-9a-f]{64}$/i.test(existing.hash),
      "Damaged journal hash",
    );
    return existing.hash;
  }
  const raw = await sign();
  const hash = keccak256(raw);
  if (!(await createRecord(path, { hash })))
    return sendOnce(dir, step, sign, broadcast);
  requireThat(
    (await broadcast(raw)).toLowerCase() === hash,
    "Relay returned a different hash",
  );
  return hash;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  requireThat(r.ok, "RPC HTTP " + r.status + " during " + method);
  const out = (await r.json()) as { result: T; error?: { code: number } };
  requireThat(
    !out.error && "result" in out,
    "RPC " + method + " failed, code " + out.error?.code,
  );
  return out.result;
}
async function mirror<T>(path: string): Promise<T | undefined> {
  const r = await fetch(MIRROR + path, { signal: AbortSignal.timeout(15000) });
  if (r.status === 404 || r.status === 429 || r.status >= 500) return;
  requireThat(r.ok, "Mirror HTTP " + r.status + " on " + path);
  return (await r.json()) as T;
}
async function poll<T>(
  get: () => Promise<T | undefined | null>,
  reason: string,
): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const item = await get();
    if (item !== undefined && item !== null) return item;
    await Bun.sleep(2500);
  }
  throw Error(reason);
}
async function receipt(hash: string) {
  const r = await poll(
    () => rpc<RpcReceipt | null>("eth_getTransactionReceipt", [hash]),
    "Missing EVM receipt for " +
      hash +
      "; keep journal and reconcile before retry",
  );
  requireThat(
    r.status === "0x1" &&
      r.transactionHash.toLowerCase() === hash.toLowerCase(),
    "Failed EVM transaction " + hash,
  );
  return r;
}
async function evidence(
  step: string,
  hash: string,
  r: RpcReceipt,
): Promise<Evidence> {
  const result = await poll(
    () =>
      mirror<{ timestamp: string; hash: string; result: string }>(
        "/contracts/results/" + hash,
      ),
    "Mirror still indexing " + hash,
  );
  requireThat(
    result.hash.toLowerCase() === hash.toLowerCase() &&
      result.result === "SUCCESS",
    "Mirror contract result mismatch " + hash,
  );
  const native = await poll(async () => {
    const t = await mirror<{ transactions: NativeTx[] }>(
      "/transactions?timestamp=" + encodeURIComponent(result.timestamp),
    );
    return t?.transactions.find(
      (x) => x.consensus_timestamp === result.timestamp,
    );
  }, "No native transaction for " + hash);
  requireThat(
    native.result === "SUCCESS" && Number.isSafeInteger(native.charged_tx_fee),
    "Missing successful native fee evidence " + hash,
  );
  return {
    step,
    hash,
    consensus: result.timestamp,
    gas: BigInt(r.gasUsed).toString(),
    feeTinybar: native.charged_tx_fee,
    transactionId: native.transaction_id,
    url: "https://hashscan.io/testnet/transaction/" + result.timestamp,
  };
}
async function unlock(folder: string, file: string, expected: string) {
  const signer = await Wallet.fromEncryptedJson(
    await readFile(join(ROOT, folder, file), "utf8"),
    await readFile(join(ROOT, folder, "password"), "utf8"),
  );
  requireThat(
    same(signer.address, expected),
    "Unexpected local signer in " + folder,
  );
  return signer;
}
async function call(
  to: string,
  abi: Interface,
  name: string,
  args: unknown[] = [],
): Promise<Result> {
  const raw = await rpc<string>("eth_call", [
    { to, data: abi.encodeFunctionData(name, args) },
    "latest",
  ]);
  return abi.decodeFunctionResult(name, raw);
}
function event(r: RpcReceipt, diamond: string, name: string) {
  const matches = r.logs.filter(
    (log) =>
      same(log.address, diamond) &&
      log.topics[0] === protocol.getEvent(name)?.topicHash,
  );
  requireThat(
    matches.length === 1,
    "Missing or ambiguous " + name + " event in " + r.transactionHash,
  );
  return protocol.decodeEventLog(name, matches[0]!.data, matches[0]!.topics);
}

async function main() {
  requireThat(
    Bun.argv.length === 3 && Bun.argv[2] === "--run",
    "Usage: bun scripts/walking-skeleton.ts --run",
  );
  requireThat(
    deployment?.chainId === 296 &&
      BigInt(await rpc<string>("eth_chainId", [])) === 296n,
    "Missing product manifest or wrong network",
  );
  const diamond = getAddress(deployment.diamond);
  const created = await receipt(deployment.transactionHash);
  const factoryEvents = new Interface([
    "event DiamondDeployed(address indexed diamond,address indexed deployer,bytes32 indexed recipeHash,bytes32 salt,address init)",
  ]);
  const deployLog = created.logs.find(
    (l) =>
      same(l.address, FACTORY) &&
      l.topics[0] === factoryEvents.getEvent("DiamondDeployed")!.topicHash &&
      same("0x" + l.topics[1]!.slice(-40), diamond),
  );
  requireThat(
    same(created.to, FACTORY) &&
      same(created.from, ADMIN) &&
      deployLog &&
      BigInt(created.blockNumber) === BigInt(deployment.blockNumber),
    "Product factory receipt mismatch",
  );
  const product = (name: string, args: unknown[] = []) =>
    call(diamond, protocol, name, args);
  const isAdmin = async (account: string) =>
    (await product("hasRole", [ZeroHash, account]))[0] === true;
  requireThat(
    (await isAdmin(ADMIN)) && !(await isAdmin(SEED)) && !(await isAdmin(BUYER)),
    "Unexpected administrator roles",
  );
  requireThat(
    same((await product("asset"))[0], USDC) &&
      (await product("maxDeposit", [SEED]))[0] >= DEPOSIT &&
      (await product("maxDeposit", [BUYER]))[0] === 0n,
    "Unexpected asset or seed permissions",
  );
  const [config, treasury] = await product("scheduleConfig");
  const [limits] = await product("limits");
  requireThat(
    config.margin >= 8n &&
      config.gasLimit > 0n &&
      config.reserve === RESERVE &&
      same(treasury, SEED) &&
      !limits.paused &&
      limits.edgeCap === 100000n &&
      limits.dailyCap === 500000n &&
      limits.lossThreshold === 50000n &&
      limits.window === 86400n,
    "Schedule, treasury or limits differ from configured demo",
  );
  const [seed, buyer] = await Promise.all([
    unlock(".env-underwriter", "wallet.json", SEED),
    unlock(".env-s4-buyer", "buyer.json", BUYER),
  ]);
  const dir = join(ROOT, ".env-walking-skeleton", diamond);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const planFile = join(dir, "plan.json");
  let plan = await readOptional<Plan>(planFile);
  const balance = async (who: string) =>
    BigInt(await rpc<string>("eth_getBalance", [who, "latest"]));
  const tokens = async (who: string): Promise<bigint> =>
    (await call(USDC, token, "balanceOf", [who]))[0];
  const allowance = async (who: string): Promise<bigint> =>
    (await call(USDC, token, "allowance", [who, diamond]))[0];
  if (!plan) {
    assertFresh(
      Array.from(await product("totals")),
      await tokens(SEED),
      await tokens(BUYER),
      await allowance(SEED),
      await allowance(BUYER),
    );
    requireThat(
      same((await product("account", [BUYER]))[0].parent, ZeroAddress),
      "Borrower already sponsored",
    );
    const initialBorrowerWei = await balance(BUYER);
    const guardPlan: Plan = {
      chain: 296,
      diamond,
      creation: deployment.transactionHash,
      seed: SEED,
      borrower: BUYER,
      initialBorrowerWei: initialBorrowerWei.toString(),
      gasFundingWei: gasTopup(initialBorrowerWei).toString(),
      expiry: Math.floor(Date.now() / 1000) + 86400,
    };
    await createRecord(planFile, guardPlan);
    plan = await readOptional<Plan>(planFile);
  }
  requireThat(
    plan?.chain === 296 &&
      plan.diamond === diamond &&
      plan.creation === deployment.transactionHash &&
      plan.seed === SEED &&
      plan.borrower === BUYER &&
      Number.isSafeInteger(plan.expiry) &&
      BigInt(plan.initialBorrowerWei) >= 0n &&
      BigInt(plan.gasFundingWei) === gasTopup(BigInt(plan.initialBorrowerWei)),
    "Journal deployment or budget mismatch",
  );

  const initialBorrowerWei = BigInt(plan.initialBorrowerWei);
  const records: Evidence[] = [];
  async function step(
    name: string,
    wallet: Signer,
    to: string,
    data: string,
    value = 0n,
    minGas = 160000n,
  ) {
    const hash = await sendOnce(
      dir,
      name,
      async () => {
        const from = wallet.address;
        if (name === "approve-deposit")
          assertFresh(
            Array.from(await product("totals")),
            await tokens(SEED),
            await tokens(BUYER),
            await allowance(SEED),
            await allowance(BUYER),
          );
        if (name === "deposit")
          requireThat(
            (await product("totalAssets"))[0] === 0n &&
              (await tokens(SEED)) === 1000000n &&
              (await allowance(SEED)) === DEPOSIT,
            "Unexpected balance before seed deposit",
          );
        if (name === "borrower-gas")
          requireThat(
            (await balance(BUYER)) === initialBorrowerWei,
            "Borrower gas balance changed before planned top-up",
          );
        if (name === "borrower-interest")
          requireThat(
            (await tokens(BUYER)) === 0n && (await tokens(SEED)) === 10000n,
            "Interest or seed balance changed before funding",
          );
        if (name === "sponsor")
          requireThat(
            same((await product("account", [BUYER]))[0].parent, ZeroAddress),
            "Prior sponsorship exists, recover original journal",
          );
        const req = { from, to, data, value: toQuantity(value) };
        const estimate = BigInt(await rpc<string>("eth_estimateGas", [req]));
        const padded = (estimate * 5n) / 4n + 30000n;
        const gasLimit = padded > minGas ? padded : minGas;
        const gasPrice = BigInt(await rpc<string>("eth_gasPrice", []));
        requireThat(
          gasLimit <= 6000000n && gasPrice > 0n && gasPrice <= 4000000000000n,
          "Gas quote exceeds demo limits for " + name,
        );
        // Leave the borrower enough HBAR to settle even if it pays the quoted origination gas.
        const budgetGas =
          name === "borrow" && estimate + 275000n > gasLimit
            ? estimate + 275000n
            : gasLimit;
        requireThat(
          (await balance(from)) >= budgetGas * gasPrice + value,
          "Insufficient test HBAR for " + name,
        );
        const nonce = Number(
          BigInt(
            await rpc<string>("eth_getTransactionCount", [from, "pending"]),
          ),
        );
        return wallet.signTransaction({
          type: 0,
          chainId: 296,
          nonce,
          to,
          data,
          value,
          gasLimit,
          gasPrice,
        });
      },
      (raw) => rpc<string>("eth_sendRawTransaction", [raw]),
    );
    const r = await receipt(hash);
    const tx = await rpc<{ input: string; value: string }>(
      "eth_getTransactionByHash",
      [hash],
    );
    requireThat(
      tx?.input.toLowerCase() === data.toLowerCase() &&
        BigInt(tx.value) === value,
      "Journal transaction calldata or value mismatch " + hash,
    );
    requireThat(
      same(r.from, wallet.address) && same(r.to, to),
      "Signer or target mismatch " + hash,
    );
    const settled = await evidence(name, hash, r);
    records.push(settled);
    console.log(json(settled));
    return r;
  }

  await step(
    "approve-deposit",
    seed,
    USDC,
    token.encodeFunctionData("approve", [diamond, DEPOSIT]),
    0n,
    800000n,
  );
  await step(
    "deposit",
    seed,
    diamond,
    protocol.encodeFunctionData("deposit", [DEPOSIT, SEED]),
    0n,
    800000n,
  );
  const funding = BigInt(plan.gasFundingWei);
  if (funding > 0n) await step("borrower-gas", seed, BUYER, "0x", funding);
  await step(
    "borrower-interest",
    seed,
    USDC,
    token.encodeFunctionData("transfer", [BUYER, FEE]),
    0n,
    800000n,
  );
  const app = id("Heirloan in-house walking skeleton v1 " + diamond);
  const consent = await buyer.signTypedData(
    {
      name: "Heirloan",
      version: "1",
      chainId: 296,
      verifyingContract: diamond,
    },
    {
      Sponsorship: [
        { name: "sponsor", type: "address" },
        { name: "child", type: "address" },
        { name: "applicationId", type: "bytes32" },
        { name: "expiry", type: "uint64" },
      ],
    },
    { sponsor: SEED, child: BUYER, applicationId: app, expiry: plan.expiry },
  );
  await step(
    "sponsor",
    seed,
    diamond,
    protocol.encodeFunctionData("sponsor", [
      BUYER,
      PRINCIPAL,
      app,
      plan.expiry,
      consent,
    ]),
  );
  const offerReceipt = await step(
    "offer",
    seed,
    diamond,
    protocol.encodeFunctionData("offer", [
      BUYER,
      PRINCIPAL,
      7200,
      FEE,
      plan.expiry,
      app,
    ]),
  );
  const offerId: bigint = event(offerReceipt, diamond, "Offered").offerId;
  await step(
    "schedule-reserve",
    seed,
    diamond,
    protocol.encodeFunctionData("fundSchedule", [offerId]),
    rpcValue(RESERVE),
  );
  await step(
    "approve-repayment",
    buyer,
    USDC,
    token.encodeFunctionData("approve", [diamond, PRINCIPAL + FEE]),
    0n,
    800000n,
  );
  const borrowData = protocol.encodeFunctionData("borrow", [offerId, FEE]);
  const supplement = "borrower-gas-shortfall";
  if (await readOptional(join(dir, supplement + ".json"))) {
    await step(supplement, seed, BUYER, "0x");
  } else if (!await readOptional(join(dir, "borrow.json"))) {
    const estimate = BigInt(await rpc<string>("eth_estimateGas", [{from: BUYER, to: diamond, data: borrowData}]));
    const price = BigInt(await rpc<string>("eth_gasPrice", []));
    const missing = borrowGasShortfall(estimate, price, await balance(BUYER));
    if (missing > 0n) await step(supplement, seed, BUYER, "0x", missing);
  }
  const draw = await step(
    "borrow",
    buyer,
    diamond,
    borrowData,
    0n,
    2650000n,
  );
  const loanId: bigint = event(draw, diamond, "Borrowed").loanId;
  await step(
    "repay",
    buyer,
    diamond,
    protocol.encodeFunctionData("repay", [loanId]),
    0n,
    275000n,
  );
  const [loan] = await product("loan", [loanId]);
  const [root] = await product("account", [SEED]);
  const [child] = await product("account", [BUYER]);
  const totals = Array.from(await product("totals")) as bigint[];
  requireThat(
    loan.status === 2n &&
      same(loan.borrower, BUYER) &&
      same(loan.sponsor, SEED) &&
      loan.principal === PRINCIPAL &&
      loan.protocolPremium + loan.delegationPremium === FEE &&
      same(child.parent, SEED) &&
      child.incoming === PRINCIPAL &&
      root.base === DEPOSIT &&
      root.outgoing === PRINCIPAL &&
      child.debt === 0n &&
      child.activeLoan === 0n &&
      child.earned === loan.protocolPremium / 2n &&
      totals[0] === DEPOSIT &&
      totals[1] === child.earned &&
      totals[2] === 0n &&
      totals[3] === FEE - child.earned &&
      totals[4] === DEPOSIT + FEE &&
      root.limit + child.limit === totals[0]! + totals[1]! &&
      (await product("claimable", [SEED]))[0] === totals[3] &&
      (await tokens(BUYER)) === 0n &&
      (await tokens(SEED)) === 9000n &&
      (await allowance(SEED)) === 0n &&
      (await allowance(BUYER)) === 0n,
    "Post-repayment reconciliation failed; keep journal",
  );
  const summary = {
    chainId: 296,
    diamond,
    seed: SEED,
    borrower: BUYER,
    inHouse: true,
    offerId,
    loanId,
    schedule: loan.schedule,
    payer: loan.payer,
    due: loan.due,
    base: totals[0],
    earned: totals[1],
    principal: totals[2],
    payables: totals[3],
    liquidUSDC: totals[4],
    outsideRevenue: 0,
    receipts: records,
  };
  console.log(json(summary));
}
if (import.meta.main)
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : "Walking skeleton failed");
    process.exitCode = 1;
  });
