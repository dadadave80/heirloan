import {
  Contract,
  Interface,
  JsonRpcProvider,
  Transaction,
  getAddress,
  keccak256,
} from "ethers";
import { join, resolve } from "node:path";
import { isolatedDiamond } from "../agent/src/books";
import { deployment } from "../web/generated/heirloan";
import {
  ADMIN,
  ADMIN_ID,
  chainFunding,
  requireAffordable,
} from "./fixture-budget";
import { checkUSDC, depthPath, txGroup } from "./fixture-default-books";
import {
  HBAR,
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
  const units = BigInt(intent.units);
  check(
    units > 0n &&
      units === unitsNeeded(BigInt(intent.startingBalance)) &&
      tx.chainId === 296n &&
      tx.type === 0 &&
      tx.from === ADMIN &&
      tx.to === token &&
      tx.value === 0n &&
      tx.nonce === intent.nonce &&
      tx.data === erc20.encodeFunctionData("transfer", [seed, units]) &&
      tx.hash === intent.hash &&
      tx.gasPrice !== null &&
      tx.gasLimit * tx.gasPrice === BigInt(intent.feeBound) &&
      BigInt(intent.feeBound) <= HBAR / 4n,
    "Signed isolated funding intent differs",
  );
  return tx;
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
      check(
        await existing(
          join(
            state,
            "public-" + deployment!.diamond.toLowerCase(),
            "default-evidence.json",
          ),
        ),
        "Public default evidence required",
      );
      check(
        (await rpc.getCode(isolatedDiamond)) === "0x",
        "Isolated deployment already exists",
      );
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
        check(
          (await balance()) === BigInt(intent.startingBalance),
          "Seed funding requirement changed before relay",
        );
        check(
          signed.nonce === (await rpc.getTransactionCount(ADMIN, "pending")),
          "Funding nonce changed",
        );
        const spent = await chainFunding(rpc, [sponsor, ...depthPath]);
        await requireAffordable(
          "isolated",
          rpc,
          seed,
          sponsor,
          [],
          spent + BigInt(intent.feeBound),
        );
        await rpc.broadcastTransaction(intent.raw);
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
        getAddress(result.from) === ADMIN &&
        getAddress(result.to) === token,
      "Wrong native funding transaction",
    );
    const native = checkUSDC(group, ADMIN_ID, seedId, Number(intent.units));
    console.log(
      JSON.stringify({
        hash: intent.hash,
        block: receipt.blockNumber,
        tokenUnits: intent.units,
        nativeId: parent.transaction_id,
        tokenTransferTime: native.consensus_timestamp,
        feeWei: String(receipt.fee),
      }),
    );
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
