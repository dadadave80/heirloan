import { fields, scheduledEvidence } from "./schedule-evidence";
import {
  Contract,
  Interface,
  JsonRpcProvider,
  Transaction,
  getAddress,
  keccak256,
  id,
  toBeHex,
} from "ethers";
import { join, resolve } from "node:path";
import { isolatedDiamond } from "../agent/src/books";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
import {
  ADMIN,
  ADMIN_ID,
  chainFunding,
  requireAffordable,
} from "./fixture-budget";
import {
  checkUSDC,
  depthPath,
  txGroup,
  nativeAccount,
} from "./fixture-default-books";
import {
  HBAR,
  TINY,
  check,
  existing,
  paddedGas,
  record,
} from "./fixture-transactions";

const url = "https://testnet.hashio.io/api";
const seed = depthPath[0]!;
const sponsor = "0x81529584971717651fF63780c13287a8dC49873a";
const token = getAddress("0x0000000000000000000000000000000000068cda");
const erc20 = new Interface([
  "function balanceOf(address) view returns(uint256)",
  "function transfer(address,uint256) returns(bool)",
]);
const seedId = "0.0.11736783";
export function unitsNeeded(balance: bigint) {
  check(balance >= 0n, "Invalid test USDC balance");
  return balance >= 50_000n ? 0n : 50_000n - balance;
}
type Intent = {
  raw: string;
  hash: string;
  units: string;
  startingBalance: string;
  nonce: number;
  feeBound: string;
};
export function verifyDepositIntent(intent: Intent) {
  const tx = Transaction.from(intent.raw);
  validateGrantTerms(tx, intent);
  check(
    tx.from === ADMIN && tx.hash === intent.hash,
    "Wrong hbar1 signature or transaction hash",
  );
  return tx;
}
export function validateGrantTerms(tx: Transaction, intent: Intent) {
  const units = BigInt(intent.units);
  check(
    units > 0n &&
      units === unitsNeeded(BigInt(intent.startingBalance)) &&
      tx.chainId === 296n &&
      tx.type === 0 &&
      tx.to === token &&
      tx.value === 0n &&
      tx.nonce === intent.nonce &&
      tx.data === erc20.encodeFunctionData("transfer", [seed, units]) &&
      tx.gasPrice !== null &&
      tx.gasLimit * tx.gasPrice === BigInt(intent.feeBound) &&
      BigInt(intent.feeBound) <= HBAR / 4n,
    "Signed isolated funding intent differs",
  );
}

const target = getAddress(deployment!.diamond);
const abi = new Interface(heirloanAbi);
export function verifyNativeSender(sender: string, actualId: string) {
  check(actualId === ADMIN_ID, "Wrong native hbar1 account");
  const a = getAddress(sender);
  check(
    a === ADMIN || a === getAddress(toBeHex(BigInt(ADMIN_ID.slice(4)), 20)),
    "Wrong native hbar1 sender",
  );
}
type FeeRow = {
  charged_tx_fee: number;
  transfers: { account: string; amount: number }[];
};
export function actualNativeFee(group: FeeRow[], maxWei: bigint) {
  let gross = 0n;
  for (const row of group) {
    check(
      Number.isSafeInteger(row.charged_tx_fee) && row.charged_tx_fee >= 0,
      "Invalid native charged fee",
    );
    const fee = BigInt(row.charged_tx_fee);
    let debit = 0n;
    for (const leg of row.transfers) {
      check(Number.isSafeInteger(leg.amount), "Invalid native transfer");
      if (leg.account === ADMIN_ID && leg.amount < 0)
        debit -= BigInt(leg.amount);
    }
    check(debit === fee, "Actual hbar1 debit differs from native charged fee");
    gross += debit;
  }
  check(
    gross > 0n && gross * TINY <= maxWei,
    "Native debit exceeds signed funding bound",
  );
  return gross;
}
export function prerequisiteIdentity(report: unknown) {
  const r = fields(report);
  check(
    r.fixture === "public-depth-eight" &&
      r.target === target &&
      typeof r.loanId === "string" &&
      /^[1-9]\d*$/.test(r.loanId) &&
      typeof r.drawHash === "string" &&
      /^0x[0-9a-f]{64}$/.test(r.drawHash),
    "Invalid public default evidence identity",
  );
  return { r, loanId: BigInt(r.loanId), drawHash: r.drawHash };
}
async function checkStageGate(rpc: JsonRpcProvider, state: string) {
  check(
    (await rpc.getCode(isolatedDiamond)) === "0x",
    "Isolated deployment already exists",
  );
  const report = await existing<unknown>(
    join(state, "public-" + target.toLowerCase(), "default-evidence.json"),
  );
  const { r, loanId, drawHash } = prerequisiteIdentity(report);
  const leaf = depthPath.at(-1)!;
  const p = new Contract(target, abi, rpc);
  const [loan, draw] = await Promise.all([
    p.getFunction("loan").staticCall(loanId),
    rpc.getTransactionReceipt(drawHash),
  ]);
  check(
    loan.status === 3n &&
      loan.principal === 1n &&
      loan.borrower === leaf &&
      loan.sponsor === depthPath.at(-2) &&
      draw?.status === 1 &&
      draw.from === leaf &&
      draw.to === target,
    "Wrong public default loan or draw",
  );
  const events = draw.logs
    .filter((l) => getAddress(l.address) === target)
    .map((l) => abi.parseLog(l));
  const booked = events.filter(
    (e) => e?.name === "Scheduled" && e.args.loanId === loanId,
  );
  const borrows = events.filter(
    (e) => e?.name === "Borrowed" && e.args.loanId === loanId,
  );
  check(
    booked.length === 1 &&
      borrows.length === 1 &&
      booked[0]!.args.payer === loan.payer &&
      booked[0]!.args.schedule === loan.schedule,
    "Unmatched public default scheduling receipt",
  );
  const terms = await p
    .getFunction("offerTerms")
    .staticCall(borrows[0]!.args.offerId);
  check(
    terms.applicationId ===
      id("Heirloan public depth fixture v1:" + target + ":" + leaf) &&
      terms.loanId === loanId,
    "Wrong public fixture application",
  );
  const proof = await scheduledEvidence(
    target,
    loan.payer,
    loan.schedule,
    loanId,
    booked[0]!.args.gasLimit,
  );
  check(
    proof.status === "confirmed" &&
      proof.block === r.callbackBlock &&
      proof.block > draw.blockNumber &&
      proof.txId === r.nativeId &&
      proof.hash.hex === r.nativeHashHex &&
      proof.timestamp === r.execution &&
      proof.scheduleId === r.scheduleId &&
      r.payer === loan.payer,
    "Wrong terminal public default receipt",
  );
}

export async function relayUnseenGrant(
  checkPrerequisite: () => Promise<void>,
  checkBalanceNonceAndBudget: () => Promise<void>,
  broadcast: () => Promise<unknown>,
) {
  await checkPrerequisite();
  await checkBalanceNonceAndBudget();
  await broadcast();
}

async function main() {
  const mode = process.argv[2] ?? "--quote";
  check(
    process.argv.length <= 3 &&
      ["--quote", "--broadcast-testnet"].includes(mode),
    "Use --quote or --broadcast-testnet",
  );
  const home = process.env.HEIRLOAN_FIXTURE_HOME;
  check(home, "Set canonical fixture root");
  const state = join(resolve(home), ".env-conservation");
  const rpc = new JsonRpcProvider(url, 296, { batchMaxCount: 1 });
  try {
    check((await rpc.getNetwork()).chainId === 296n, "Wrong network");
    const usdc = new Contract(token, erc20, rpc);
    const balance = () =>
      usdc.getFunction("balanceOf").staticCall(seed) as Promise<bigint>;
    const dir = join(state, "isolated-deposit-funding");
    let intent = await existing<Intent>(join(dir, "grant.json"));
    if (!intent) {
      const opening = await balance();
      const units = unitsNeeded(opening);
      if (!units) {
        console.log("Seed already holds the isolated deposit.");
        return;
      }
      const data = erc20.encodeFunctionData("transfer", [seed, units]);
      const price = (await rpc.getFeeData()).gasPrice;
      check(price && price <= 4_000_000_000_000n, "Invalid gas price");
      const gas = paddedGas(
        await rpc.estimateGas({ from: ADMIN, to: token, data }),
        price,
      );
      const fee = gas * price;
      check(fee <= HBAR / 4n, "USDC transfer exceeds fee ceiling");
      check(
        (await usdc.getFunction("balanceOf").staticCall(ADMIN)) >= units,
        "Funder has insufficient test USDC",
      );
      console.log(
        JSON.stringify({
          seed,
          seedId,
          token,
          units: String(units),
          maximumFeeWei: String(fee),
        }),
      );
      if (mode === "--quote") return;
      await checkStageGate(rpc, state);
      const spent = await chainFunding(rpc, [sponsor, ...depthPath]);
      await requireAffordable("isolated", rpc, seed, sponsor, [], spent + fee);
      const nonce = await rpc.getTransactionCount(ADMIN, "pending");
      check(
        nonce === (await rpc.getTransactionCount(ADMIN, "latest")),
        "Unsettled admin nonce",
      );
      const proc = Bun.spawn(
        [
          "cast",
          "mktx",
          token,
          data,
          "--account",
          "hbar1",
          "--from",
          ADMIN,
          "--chain",
          "296",
          "--rpc-url",
          url,
          "--legacy",
          "--gas-price",
          String(price),
          "--gas-limit",
          String(gas),
          "--nonce",
          String(nonce),
        ],
        { stdin: "inherit", stdout: "pipe", stderr: "inherit" },
      );
      const raw = (await new Response(proc.stdout).text()).trim();
      check(
        (await proc.exited) === 0 && /^0x[0-9a-f]+$/i.test(raw),
        "Local signer did not return a signed transaction",
      );
      const candidate = {
        raw,
        hash: keccak256(raw),
        units: String(units),
        startingBalance: String(opening),
        nonce,
        feeBound: String(fee),
      };
      verifyDepositIntent(candidate);
      intent = await record(dir, "grant", candidate);
    }
    const signed = verifyDepositIntent(intent);
    let receipt = await rpc.getTransactionReceipt(intent.hash);
    if (!receipt) {
      if (mode === "--quote") {
        console.log(
          JSON.stringify({ signedHash: intent.hash, status: "pending" }),
        );
        return;
      }
      if (!(await rpc.getTransaction(intent.hash))) {
        const retained = intent;
        await relayUnseenGrant(
          () => checkStageGate(rpc, state),
          async () => {
            check(
              (await balance()) === BigInt(retained.startingBalance),
              "Seed funding requirement changed before relay",
            );
            check(
              signed.nonce ===
                (await rpc.getTransactionCount(ADMIN, "pending")),
              "Funding nonce changed",
            );
            const spent = await chainFunding(rpc, [sponsor, ...depthPath]);
            await requireAffordable(
              "isolated",
              rpc,
              seed,
              sponsor,
              [],
              spent + BigInt(retained.feeBound),
            );
          },
          () => rpc.broadcastTransaction(retained.raw),
        );
      }
      receipt = await rpc.waitForTransaction(intent.hash, 1, 90000);
    }
    check(
      receipt?.status === 1 &&
        receipt.from === ADMIN &&
        receipt.to === token &&
        receipt.fee <= BigInt(intent.feeBound),
      "Isolated funding receipt mismatch",
    );
    const { result, parent, group } = await txGroup(intent.hash);
    check(
      result.block_number === receipt.blockNumber &&
        getAddress(result.to) === token,
      "Wrong native funding transaction",
    );
    verifyNativeSender(result.from, await nativeAccount(ADMIN));
    const feeTinybars = actualNativeFee(group, BigInt(intent.feeBound));
    const native = checkUSDC(group, ADMIN_ID, seedId, Number(intent.units));
    console.log(
      JSON.stringify({
        hash: intent.hash,
        block: receipt.blockNumber,
        tokenUnits: intent.units,
        nativeId: parent.transaction_id,
        tokenTransferTime: native.consensus_timestamp,
        rpcFeeWei: String(receipt.fee),
        actualFeeTinybars: String(feeTinybars),
      }),
    );
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
