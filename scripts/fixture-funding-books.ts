import { getAddress, id } from "ethers";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { book, isolatedDiamond, type Book } from "../agent/src/books";
import { deployment } from "../web/generated/heirloan";
import { ADMIN, ADMIN_ID, settledFundingDebit } from "./fixture-budget";
import { check, TINY } from "./fixture-transactions";
import { depthPath, tagReceiptCounts, txGroup } from "./fixture-default-books";
import { fields, mirrorJson, text } from "./schedule-evidence";
import { publishVerified } from "./publish-verified-books";

type Group = Awaited<ReturnType<typeof txGroup>>;
const sponsor = getAddress("0x81529584971717651ff63780c13287a8dc49873a");
export function fundingLines(
  group: Group,
  recipient: string,
  receiverId: string,
  scope: string,
  amount: bigint,
  auditedDebit: bigint,
) {
  const { result, parent, group: rows } = group;
  const isolated = scope === "isolated-" + isolatedDiamond;
  check(
    scope === "conservation-" + deployment!.diamond.toLowerCase()
      ? recipient === sponsor
      : scope === "public-" + deployment!.diamond.toLowerCase()
        ? depthPath.includes(recipient)
        : isolated && recipient === depthPath[0],
    "Funding recipient outside fixture scope",
  );
  const nativeAddress = (s: string) => BigInt(s.slice(4));
  check(
    (getAddress(result.from) === ADMIN ||
      BigInt(result.from) === nativeAddress(ADMIN_ID)) &&
      (getAddress(result.to) === recipient ||
        BigInt(result.to) === nativeAddress(receiverId)) &&
      result.function_parameters === "0x" &&
      BigInt(result.amount) === amount &&
      amount > 0n &&
      auditedDebit <= 5000000000n &&
      auditedDebit >= amount,
    "Unverified fixture grant",
  );
  const lines: Book[] = [];
  let total = 0n;
  for (const r of rows) {
    check(
      !r.scheduled && r.result === "SUCCESS" && r.token_transfers.length === 0,
      "Unexpected funds in native grant",
    );
    const negatives = r.transfers.filter(
      (t) => t.account === ADMIN_ID && t.amount < 0,
    );
    const gross = negatives.reduce((a, t) => a - BigInt(t.amount), 0n);
    const grant =
      r.consensus_timestamp === parent.consensus_timestamp ? amount : 0n;
    const common = {
      transactionId: r.transaction_id,
      timestamp: r.consensus_timestamp,
      nonce: r.nonce,
      payer: ADMIN_ID,
      counterparty: "in-house" as const,
      ...(isolated ? { fixture: "isolated-breaker" as const } : {}),
    };
    const credit = r.transfers
      .filter((t) => t.account === receiverId)
      .reduce((a, t) => a + BigInt(t.amount), 0n);
    check(
      credit === grant,
      "Native beneficiary credit differs from measured grant",
    );
    check(
      gross === grant + BigInt(r.charged_tx_fee),
      "Funding fee differs from actual hbar1 debit",
    );
    if (grant > 0n)
      lines.push(
        book("gasFunding", {
          ...common,
          seller: receiverId,
          amount: Number(grant),
        }),
      );
    if (r.charged_tx_fee > 0)
      lines.push(
        book("network", {
          ...common,
          seller: "network",
          amount: r.charged_tx_fee,
        }),
      );
    total += gross;
  }
  check(
    total === auditedDebit,
    "Grant legs do not sum to independently verified funding debit",
  );
  return tagReceiptCounts(lines);
}
if (import.meta.main) {
  const [mode, slot] = process.argv.slice(2);
  check(
    (mode === "--verify" || mode === "--testnet") &&
      slot &&
      /^fund-\d{4}$/.test(slot),
    "Use --verify|--testnet fund-NNNN",
  );
  const state = join(
    resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? "."),
    ".env-conservation",
  );
  const journal = JSON.parse(
    await readFile(join(state, "funding", slot + ".json"), "utf8"),
  );
  check(
    typeof journal.request === "string" &&
      /^[0-9a-f]{64}$/.test(journal.request),
    "Wrong funding journal request",
  );
  const request = JSON.parse(
    await readFile(
      join(state, "funding-requests", journal.request + ".json"),
      "utf8",
    ),
  );
  check(
    id(JSON.stringify(request)).slice(2) === journal.request &&
      request.from === journal.recipient,
    "Measured funding request differs",
  );
  const group = await txGroup(journal.hash),
    who = getAddress(request.from);
  const a = fields(
    await mirrorJson("/accounts/" + who + "?transactions=false"),
  );
  check(getAddress(String(a.evm_address)) === who, "Account alias mismatch");
  const receiverId = text(a.account, /^0\.0\.[1-9]\d*$/, "grant beneficiary");
  const signed = BigInt(journal.value);
  check(signed % TINY === 0n, "Fractional tinybar grant");
  const debit = await settledFundingDebit(
    journal.hash,
    who,
    signed,
    group.result.block_number,
  );
  check(debit % TINY === 0n, "Fractional native debit");
  const lines = fundingLines(
    group,
    who,
    receiverId,
    request.scope,
    signed / TINY,
    debit / TINY,
  );
  console.log(
    JSON.stringify({
      slot,
      scope: request.scope,
      recipient: receiverId,
      hash: journal.hash,
      amountTinybars: String(signed / TINY),
      totalDebitTinybars: String(debit / TINY),
    }),
  );
  await publishVerified(
    lines,
    mode,
    (home) => join(home, ".env-conservation", "hcs", "funding"),
    false,
    true,
  );
}
