// Withdraw only the verified unused portion of one settled grouped operating grant.
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { JsonRpcProvider, Wallet, Transaction, getAddress } from "ethers";
import { ADMIN, feeCeilings, settledFundingDebit } from "./fixture-budget";
import {
  check,
  existing,
  FixtureTransactions,
  currentIntent,
  TINY,
  paddedGas,
} from "./fixture-transactions";
import { fields, rows, text, mirrorJson } from "./schedule-evidence";
const sponsor = "0x81529584971717651fF63780c13287a8dC49873a",
  seed = "0x27948195325941D2Cb528c075338335EdF02c79C",
  diamond = "0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19";
export function groupResidual(
  value: bigint,
  expenses: bigint,
  opening: bigint,
  closing: bigint,
  fee: bigint,
) {
  check(
    value > 0n &&
      expenses >= 0n &&
      fee > 0n &&
      opening + value === closing + expenses,
    "Sponsor balance has other movements; reconcile before recovering any funds",
  );
  const unused = value - expenses - fee;
  return unused > 0n ? (unused / TINY) * TINY : 0n;
}
async function accountId(address: string) {
  const account = fields(await mirrorJson("/accounts/" + address));
  check(
    getAddress(
      text(account.evm_address, /^0x[0-9a-f]{40}$/i, "funding identity"),
    ) === address && account.deleted === false,
    "Wrong native account alias",
  );
  return text(account.account, /^0\.0\.[1-9]\d*$/, "funding identity ID");
}
async function nativeFee(hash: string, block: number, sourceId: string) {
  const r = fields(await mirrorJson("/contracts/results/" + hash));
  check(
    r.hash === hash && r.block_number === block && r.result === "SUCCESS",
    "Unexpected sponsorship result",
  );
  const stamp = text(r.timestamp, /^\d{10}\.\d{9}$/, "sponsorship timestamp");
  const parents = rows(
    fields(await mirrorJson("/transactions?timestamp=" + stamp)).transactions,
  )
    .map(fields)
    .filter(
      (t) =>
        t.consensus_timestamp === stamp &&
        t.nonce === 0 &&
        t.name === "ETHEREUMTRANSACTION" &&
        t.result === "SUCCESS",
    );
  check(parents.length === 1, "Missing native sponsorship");
  const parent = parents[0]!,
    fee = parent.charged_tx_fee;
  check(
    typeof fee === "number" && Number.isSafeInteger(fee) && fee > 0,
    "Missing sponsorship fee",
  );
  const debits = rows(parent.transfers)
    .map(fields)
    .filter((x) => x.account === sourceId);
  check(
    debits.length === 1 && debits[0]!.amount === -fee,
    "Unexpected sponsor debit",
  );
  return BigInt(fee) * TINY;
}
async function main() {
  const home = process.env.HEIRLOAN_FIXTURE_HOME,
    hash = process.argv[2];
  check(
    home && hash && /^0x[0-9a-f]{64}$/.test(hash),
    "Provide canonical home and a grouped funding hash",
  );
  const state = join(resolve(home), ".env-conservation"),
    run = join(state, "conservation-" + diamond.toLowerCase()),
    funds = join(state, "funding");
  const evidence = await existing<{
    diamond: string;
    sponsor: string;
    count: number;
    afterBlock: number;
    receipts: { hash: string; block: number }[];
  }>(join(run, "evidence.json"));
  check(
    evidence?.count === 20 &&
      evidence.receipts.length === 20 &&
      evidence.sponsor === sponsor &&
      evidence.diamond === diamond,
    "Missing verified twenty-edge evidence",
  );
  const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
    batchMaxCount: 1,
  });
  try {
    check((await rpc.getNetwork()).chainId === 296n, "Wrong chain");
    const sourceId = await accountId(sponsor);
    check(
      sourceId === "0.0.11736454" && (await accountId(seed)) === "0.0.11736783",
      "Changed sponsor or designated seed recipient",
    );
    let indices: number[] | undefined;
    let firstBlock = 0,
      totalGrants = 0n;
    const names = (await readdir(funds))
      .filter((n) => /^fund-\d+\.json$/.test(n))
      .sort((a, b) => Number(a.slice(5, -5)) - Number(b.slice(5, -5)));
    for (const name of names) {
      const slot = fields(
        JSON.parse(await readFile(join(funds, name), "utf8")),
      );
      if (slot.recipient !== sponsor || (!indices && !slot.batch)) continue;
      const ref = text(slot.request, /^[0-9a-f]{64}$/, "funding request");
      const request = fields(
        JSON.parse(
          await readFile(
            join(state, "funding-requests", ref + ".json"),
            "utf8",
          ),
        ),
      );
      if (request.scope !== "conservation-" + diamond.toLowerCase()) continue;
      const fundingHash = text(slot.hash, /^0x[0-9a-f]{64}$/, "funding hash");
      const [grant, receipt] = await Promise.all([
        rpc.getTransaction(fundingHash),
        rpc.getTransactionReceipt(fundingHash),
      ]);
      check(receipt, "Unsettled sponsor funding; reconcile first");
      if (receipt.status === 0) continue;
      check(
        grant &&
          receipt.status === 1 &&
          grant.from === ADMIN &&
          grant.to === sponsor &&
          grant.chainId === 296n &&
          grant.data === "0x" &&
          grant.value === BigInt(text(slot.value, /^\d+$/, "funding amount")),
        "Unexpected funding grant",
      );
      if (!indices) {
        check(
          fundingHash === hash,
          "Use the earliest successful grouped grant to recover the complete balance once",
        );
        firstBlock = receipt.blockNumber;
        indices = rows(fields(slot.batch).steps).map((s) => {
          const i = fields(s).index;
          check(
            typeof i === "number" &&
              Number.isSafeInteger(i) &&
              i >= 0 &&
              i < 20,
            "Unexpected group index",
          );
          return i;
        });
      }
      check(
        receipt.blockNumber >= firstBlock &&
          receipt.blockNumber <= evidence.afterBlock,
        "Funding outside the finished conservation window",
      );
      await settledFundingDebit(
        fundingHash,
        sponsor,
        grant.value,
        receipt.blockNumber,
      );
      totalGrants += grant.value;
    }
    check(
      indices?.length &&
        indices.every((i, n) => i === 20 - indices!.length + n),
      "Missing complete sponsorship suffix",
    );
    let expenses = 0n;
    for (const i of indices) {
      const e = evidence.receipts[i]!,
        tx = await rpc.getTransactionReceipt(e.hash);
      check(
        tx?.status === 1 &&
          tx.from === sponsor &&
          tx.to === diamond &&
          tx.blockNumber === e.block &&
          tx.blockNumber > firstBlock,
        "Unexpected grouped operation",
      );
      expenses += await nativeFee(e.hash, e.block, sourceId);
    }
    const opening = await rpc.getBalance(sponsor, firstBlock - 1),
      closing = await rpc.getBalance(sponsor, evidence.afterBlock);
    const key = "recover-" + hash.slice(2);
    const original = await currentIntent(run, key);
    if (!original || !(await rpc.getTransaction(original.hash))) {
      const [currentBalance, finalNonce, pendingNonce] = await Promise.all([
        rpc.getBalance(sponsor),
        rpc.getTransactionCount(sponsor, evidence.afterBlock),
        rpc.getTransactionCount(sponsor, "pending"),
      ]);
      check(
        currentBalance === closing && finalNonce === pendingNonce,
        "Sponsor has moved since fixture close; reconcile before sweeping",
      );
    }
    const price = (await rpc.getFeeData()).gasPrice;
    check(price, "Missing recovery quote");
    const fee = original
      ? Transaction.from(original.raw).gasLimit *
        Transaction.from(original.raw).gasPrice!
      : paddedGas(
          await rpc.estimateGas({ from: sponsor, to: seed, value: TINY }),
          price,
        ) * price;
    check(fee > 0n && fee <= feeCeilings.topup, "Unexpected recovery fee");
    const maximum = groupResidual(totalGrants, expenses, opening, closing, fee);
    const value = original ? Transaction.from(original.raw).value : maximum;
    check(
      value >= 0n && value <= maximum,
      "Recorded recovery exceeds the verified surplus",
    );

    console.log(
      JSON.stringify({
        fundingHash: hash,
        totalGrantsWei: String(totalGrants),
        expensesWei: String(expenses),
        recoveryWei: String(value),
        maxFeeWei: String(fee),
        receiver: seed,
      }),
    );
    if (!value || !process.argv.includes("--broadcast-testnet")) return;
    const wallet = await Wallet.fromEncryptedJson(
      await readFile(join(home, ".env-s4-buyer", "buyer.json"), "utf8"),
      await readFile(join(home, ".env-s4-buyer", "password"), "utf8"),
    );
    check(wallet.address === getAddress(sponsor), "Wrong sponsor");
    // The final argument preserves the sponsor’s pre-grant balance when signing or relaying.
    await new FixtureTransactions(rpc, run, true).send(
      key,
      wallet,
      seed,
      "0x",
      value,
      fee,
      opening,
    );
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
