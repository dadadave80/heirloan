import { join } from "node:path";
import { book, replayBooks, type Book } from "../agent/src/books";
import type { JournalRecord } from "../agent/src/journal";
import evidence from "../agent/data/second-level-loan.json";
import { check } from "./fixture-transactions";
import { publishVerified } from "./publish-verified-books";
const funder = "0.0.10499114",
  borrower = "0.0.11740754",
  link = { loanId: "2" };
const activation = {
  payer: funder,
  transactionId: evidence.activation.transactionId,
  timestamp: "1796450708.997400104",
  nonce: 0,
  counterparty: "in-house" as const,
};
const pre = [
  book(
    "gasFunding",
    { ...activation, seller: borrower, amount: 1250000000 },
    link,
  ),
  book(
    "network",
    { ...activation, seller: "network", amount: 115492640 },
    link,
  ),
  book(
    "network",
    {
      ...activation,
      payer: borrower,
      transactionId: "0.0.7314364-1796450920-222985518",
      timestamp: "1796450925.479010104",
      seller: "network",
      amount: 138032720,
    },
    link,
  ),
  book(
    "network",
    {
      ...activation,
      transactionId: evidence.nativeGrant.transactionId,
      timestamp: "1796450996.039107104",
      seller: "network",
      amount: 7002640,
    },
    link,
  ),
  ...(evidence.prefundBooks as Book[]),
];
export function stageRecords(): JournalRecord[] {
  const window = evidence.books as Book[];
  const { opening, closing } = evidence.cashWindow;
  const result = replayBooks(window, opening, closing);
  check(
    result.underwriterNetUSDC === 40 && result.confirmedOutsideRevenue === 0,
    "Window income mismatch",
  );
  const lines = [...pre, ...window];
  const fees = lines
    .filter((l) => l.body.kind === "network")
    .reduce((n, l) => n + l.body.amount, 0);
  check(
    fees === Number(evidence.feesSpentTinybars),
    "Missing stage network expense",
  );
  const counts = new Map<string, number>();
  for (const {
    body: { timestamp },
  } of lines)
    counts.set(timestamp, (counts.get(timestamp) ?? 0) + 1);
  return [
    ...lines.map((l) => {
      const count = counts.get(l.body.timestamp)!;
      return book(
        l.body.kind,
        { ...l.body, ...(count > 1 ? { receiptLineCount: count } : {}) },
        link,
      );
    }),
    evidence.outcome as JournalRecord,
  ];
}
if (import.meta.main)
  await publishVerified(
    stageRecords(),
    process.argv[2] ?? "",
    (home) => join(home, ".env-second-level", "hcs"),
    true,
  );
