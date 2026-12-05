// Read-only by default. The first product-loan funder may recover its surplus only after a matching admin receipt.
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  Contract,
  Interface,
  JsonRpcProvider,
  Wallet,
  HDNodeWallet,
  getAddress,
} from "ethers";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
import { chainFunding } from "./fixture-budget";
import { scheduledEvidence, originalSchedule } from "./schedule-evidence";
import {
  check,
  FixtureTransactions,
  paddedGas,
  HBAR,
  existing,
  verifyFixtureRoot,
} from "./fixture-transactions";
const productAddress = "0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19",
  seed = "0x27948195325941D2Cb528c075338335EdF02c79C",
  admin = "0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd";
const iface = new Interface(heirloanAbi),
  payerAbi = new Interface([
    "function funder() view returns(address)",
    "function diamond() view returns(address)",
    "function released() view returns(bool)",
    "function withdrawRefund(address)",
    "event RefundWithdrawn(address indexed funder,address indexed receiver,uint256 amount)",
  ]);
async function main() {
  const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
    batchMaxCount: 1,
  });
  try {
    check(
      deployment?.diamond === productAddress &&
        (await rpc.getNetwork()).chainId === 296n,
      "Wrong first-loan product",
    );
    const home = process.env.HEIRLOAN_FIXTURE_HOME;
    const fixture = process.argv.includes("--public-fixture");
    let fixtureDigest: string | undefined;
    let recipients: string[] = [];
    let loanId = 1n,
      borrower = "0x81529584971717651fF63780c13287a8dC49873a";
    if (fixture) {
      check(home, "Set the canonical fixture home");
      const dir = join(
        resolve(home),
        ".env-conservation",
        "public-" + productAddress.toLowerCase(),
      );
      const report = await existing<{
        fixture: string;
        target: string;
        loanId: string;
        attestationDigest: string;
      }>(join(dir, "default-evidence.json"));
      check(
        report?.fixture === "public-depth-eight" &&
          report.target === productAddress &&
          /^[1-9]\d*$/.test(report.loanId),
        "Missing confirmed public fixture evidence",
      );
      loanId = BigInt(report.loanId);
      fixtureDigest = report.attestationDigest;
      const root = await Wallet.fromEncryptedJson(
        await readFile(
          join(home, ".env-conservation", "children.json"),
          "utf8",
        ),
        await readFile(join(home, ".env-s4-buyer", "password"), "utf8"),
      );
      check(root instanceof HDNodeWallet, "Unexpected fixture wallet");
      verifyFixtureRoot(root);
      borrower = root.deriveChild(27).address;
      recipients = [
        seed,
        "0x81529584971717651fF63780c13287a8dC49873a",
        ...Array.from(
          { length: 8 },
          (_, i) => root.deriveChild(20 + i).address,
        ),
      ];
    }
    const product = new Contract(productAddress, iface, rpc),
      l = await product.getFunction("loan").staticCall(loanId),
      payer = new Contract(l.payer, payerAbi, rpc);
    check(
      l.status === (fixture ? 3n : 2n) &&
        (fixture || l.sponsor === seed) &&
        l.borrower === borrower &&
        (await payer.getFunction("funder").staticCall()) === seed &&
        (await payer.getFunction("diamond").staticCall()) === productAddress,
      "First-loan refund binding mismatch",
    );
    const schedule = await originalSchedule(
      productAddress,
      l.payer,
      l.schedule,
      loanId,
      l.due,
    );
    const evidence = await scheduledEvidence(
      productAddress,
      l.payer,
      l.schedule,
      loanId,
      schedule.gasLimit,
    );
    check(
      evidence.expiry === String(schedule.expiry) + ".000000000",
      "Native expiry differs from the original event",
    );
    if (evidence.status === "pending") {
      console.log(JSON.stringify(evidence));
      return;
    }
    if (fixture)
      check(
        fixtureDigest === evidence.hash.digest,
        "Saved public default digest differs from native receipt",
      );
    const value = await rpc.getBalance(l.payer),
      released = await payer.getFunction("released").staticCall();
    const reserved = schedule.reserveTinybars * 10000000000n;
    const scheduledFeeWei = BigInt(evidence.fee) * 10000000000n;
    check(
      value <= reserved - scheduledFeeWei,
      "Payer surplus exceeds funded reserve less the verified fee",
    );
    const report = {
      loanId: String(loanId),
      payer: l.payer,
      funder: seed,
      surplusWei: String(value),
      released,
      evidence,
      attestation: {
        from: admin,
        to: productAddress,
        data: iface.encodeFunctionData("confirmTerminalReceipt", [
          loanId,
          evidence.hash.digest,
        ]),
      },
    };
    if (fixture && !released) {
      const price = (await rpc.getFeeData()).gasPrice;
      check(price, "Missing attestation gas price");
      const feeBound =
        paddedGas(await rpc.estimateGas(report.attestation), price) * price;
      const paid = await chainFunding(rpc, recipients);
      check(
        paid + feeBound <= 50n * HBAR,
        "Attestation exceeds remaining fixture funding budget",
      );
      console.log(
        JSON.stringify({
          attestationGasPrice: String(price),
          attestationGasLimit: String(feeBound / price),
          priorFundingWei: String(paid),
        }),
      );
    }
    console.log(JSON.stringify(report));
    const flag = process.argv.indexOf("--attestation");
    if (!process.argv.includes("--withdraw-after-attestation") && flag < 0)
      return;
    check(
      released &&
        flag >= 0 &&
        /^0x[0-9a-f]{64}$/i.test(process.argv[flag + 1] ?? ""),
      "Provide the original confirmed admin attestation receipt",
    );
    const receipt = await rpc.getTransactionReceipt(process.argv[flag + 1]!);
    check(
      receipt?.status === 1 &&
        receipt.from === admin &&
        receipt.to === productAddress &&
        receipt.blockNumber >= evidence.block,
      "Unverified admin confirmation",
    );
    const matched = receipt.logs
      .filter((x) => x.address === productAddress)
      .map((x) => iface.parseLog(x))
      .some(
        (e) =>
          e?.name === "TerminalReceiptConfirmed" &&
          e.args.loanId === loanId &&
          e.args.payer === l.payer &&
          e.args.nativeReceiptHash === evidence.hash.digest,
      );
    check(matched, "Attestation digest, loan or payer mismatch");
    if (!process.argv.includes("--withdraw-after-attestation")) return;
    check(home, "Set the canonical project keystore home");
    const dir = join(
      resolve(home),
      ".env-walking-skeleton",
      productAddress,
      fixture ? "public-refund-" + String(loanId) : "refund",
    );
    if (value === 0n && !(await existing(join(dir, "withdraw.json")))) {
      console.log("No surplus remains in this payer");
      return;
    }
    const signer = await Wallet.fromEncryptedJson(
      await readFile(join(home, ".env-underwriter", "wallet.json"), "utf8"),
      await readFile(join(home, ".env-underwriter", "password"), "utf8"),
    );
    check(signer.address === seed, "Unexpected refund signer");
    const tx = new FixtureTransactions(
      rpc,
      dir,
      process.argv.includes("--broadcast-testnet"),
    );
    const result = await tx.send(
      "withdraw",
      signer,
      l.payer,
      payerAbi.encodeFunctionData("withdrawRefund", [seed]),
      0n,
      400000000000000000n,
    );
    if (!result) return;
    const e = result.logs
      .filter((x) => x.address === getAddress(l.payer))
      .map((x) => payerAbi.parseLog(x))
      .find((v) => v?.name === "RefundWithdrawn");
    check(
      e?.args.funder === seed &&
        e.args.receiver === seed &&
        e.args.amount > 0n &&
        e.args.amount ===
          (await rpc.getBalance(l.payer, result.blockNumber - 1)) &&
        (await rpc.getBalance(l.payer, result.blockNumber)) === 0n,
      "Refund receipt mismatch",
    );
    console.log(
      JSON.stringify({
        refundHash: result.hash,
        amountWei: String(e.args.amount),
        receiver: seed,
      }),
    );
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
