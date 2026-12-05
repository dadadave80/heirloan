// Read-only by default. The first product-loan funder may recover its surplus only after a matching admin receipt.
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  Contract,
  Interface,
  JsonRpcProvider,
  Wallet,
  id,
  getAddress,
  type TransactionReceipt,
} from "ethers";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
import { chainFunding } from "./fixture-budget";
import {
  scheduledEvidence,
  originalSchedule,
  fields,
  rows,
  mirrorJson,
  text,
} from "./schedule-evidence";
import {
  check,
  FixtureTransactions,
  paddedGas,
  HBAR,
  TINY,
  existing,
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
export function refundAmounts(
  emittedTinybars: bigint,
  priorWei: bigint,
  afterWei: bigint,
  nativeDebit: bigint,
  netCredit: bigint,
  fee: bigint,
) {
  check(
    emittedTinybars > 0n &&
      emittedTinybars * TINY === priorWei &&
      afterWei === 0n,
    "Refund event and Hashio wei balances differ",
  );
  check(
    fee > 0n &&
      nativeDebit === -emittedTinybars &&
      netCredit + fee === emittedTinybars,
    "Native refund or original funder fee differs",
  );
  return {
    amountTinybars: String(emittedTinybars),
    amountWei: String(emittedTinybars * TINY),
    feeTinybars: String(fee),
    netCreditTinybars: String(netCredit),
  };
}
async function verifyWithdrawal(
  rpc: JsonRpcProvider,
  payerAddress: string,
  payerId: string,
  result: TransactionReceipt,
  attestationBlock: number,
) {
  check(
    result.status === 1 &&
      result.from === seed &&
      result.to === payerAddress &&
      result.blockNumber >= attestationBlock,
    "Wrong settled withdrawal",
  );
  const events = result.logs
    .filter((x) => x.address === getAddress(payerAddress))
    .map((x) => payerAbi.parseLog(x))
    .filter((v) => v?.name === "RefundWithdrawn");
  check(
    events.length === 1 &&
      events[0]?.args.funder === seed &&
      events[0].args.receiver === seed,
    "Wrong refund event funder or receiver",
  );
  const indexed = fields(await mirrorJson("/contracts/results/" + result.hash));
  check(
    indexed.hash === result.hash &&
      indexed.block_number === result.blockNumber &&
      indexed.result === "SUCCESS",
    "Native refund result mismatch",
  );
  const stamp = text(indexed.timestamp, /^\d{10}\.\d{9}$/, "refund timestamp");
  const page = fields(await mirrorJson("/transactions?timestamp=" + stamp));
  const transactions = rows(page.transactions)
    .map(fields)
    .filter(
      (t) =>
        t.consensus_timestamp === stamp &&
        t.name === "ETHEREUMTRANSACTION" &&
        t.result === "SUCCESS" &&
        t.nonce === 0,
    );
  check(transactions.length === 1, "Ambiguous refund at consensus timestamp");
  const native = transactions[0]!,
    fee = native.charged_tx_fee;
  check(
    typeof fee === "number" && Number.isSafeInteger(fee),
    "Invalid native refund fee",
  );
  const legs = rows(native.transfers).map(fields);
  function amount(account: string) {
    const group = legs.filter((x) => x.account === account);
    check(
      group.length === 1 &&
        typeof group[0]?.amount === "number" &&
        Number.isSafeInteger(group[0].amount),
      "Missing unique refund transfer",
    );
    return BigInt(group[0].amount);
  }
  const recipient = fields(await mirrorJson("/accounts/" + seed));
  check(
    getAddress(
      text(recipient.evm_address, /^0x[0-9a-f]{40}$/i, "refund receiver alias"),
    ) === seed && recipient.deleted === false,
    "Wrong native refund receiver",
  );
  const receiverId = text(
    recipient.account,
    /^0\.0\.[1-9]\d*$/,
    "refund receiver ID",
  );
  const amounts = refundAmounts(
    events[0].args.amount,
    await rpc.getBalance(payerAddress, result.blockNumber - 1),
    await rpc.getBalance(payerAddress, result.blockNumber),
    amount(payerId),
    amount(receiverId),
    BigInt(fee),
  );
  console.log(
    JSON.stringify({
      refundHash: result.hash,
      consensusTimestamp: stamp,
      receiver: seed,
      ...amounts,
    }),
  );
}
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
        positions: unknown;
      }>(join(dir, "default-evidence.json"));
      check(
        report?.fixture === "public-depth-eight" &&
          report.target === productAddress &&
          /^[1-9]\d*$/.test(report.loanId),
        "Missing confirmed public fixture evidence",
      );
      loanId = BigInt(report.loanId);
      fixtureDigest = report.attestationDigest;
      const path = rows(report.positions).map((p) =>
        getAddress(text(fields(p).who, /^0x[0-9a-f]{40}$/i, "fixture account")),
      );
      check(
        path.length === 9 &&
          path[0] === seed &&
          id(
            path
              .slice(1)
              .map((a) => a.toLowerCase())
              .join(","),
          ) ===
            "0x1724c8dc46e81a2ff98833a3cbef985bfc31b0fdc8e559aa5ee0009d4186ea0b",
        "Incorrect public fixture path",
      );
      borrower = path[8]!;
      recipients = [...path, "0x81529584971717651fF63780c13287a8dC49873a"];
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
    const flag = process.argv.indexOf("--attestation"),
      receiptFlag = process.argv.indexOf("--withdrawal-receipt");
    if (
      !process.argv.includes("--withdraw-after-attestation") &&
      flag < 0 &&
      receiptFlag < 0
    )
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
    if (receiptFlag >= 0) {
      const hash = process.argv[receiptFlag + 1];
      check(
        hash && /^0x[0-9a-f]{64}$/i.test(hash),
        "Provide a withdrawal transaction hash",
      );
      const withdrawal = await rpc.getTransactionReceipt(hash);
      check(withdrawal, "Withdrawal receipt unavailable");
      await verifyWithdrawal(
        rpc,
        l.payer,
        evidence.payerId,
        withdrawal,
        receipt.blockNumber,
      );
      return;
    }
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
    await verifyWithdrawal(
      rpc,
      l.payer,
      evidence.payerId,
      result,
      receipt.blockNumber,
    );
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
