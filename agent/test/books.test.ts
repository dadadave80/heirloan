import { test, expect } from "bun:test";
import {
  applicationPaymentBook,
  riskPaymentBook,
  book,
  replayBooks,
  type PaymentEvidence,
} from "../src/books";
import {
  firstLoanBooks,
  firstLoanPeriod,
} from "../../scripts/first-loan-books";

const payment: PaymentEvidence = {
  applicationId: "0x" + "a".repeat(64),
  timestamp: "1796431524.412570750",
  transactionId: "0.0.3-1796431520-100000000",
  amount: 500,
  payer: "0.0.10",
  seller: "0.0.20",
  counterparty: "in-house",
};
test("first live in-house period reconciles to four independent historical Mirror balances", () => {
  const r = replayBooks(
    [...firstLoanBooks, ...firstLoanBooks].reverse(),
    firstLoanPeriod.opening,
    firstLoanPeriod.closing,
  );
  expect(r.uniqueRecords).toBe(22);
  expect(r.grossInterest).toBe(1000);
  expect(r.loanClaimIncome).toBe(600);
  expect(r.underwriterNetUSDC).toBe(-400);
  expect(r.networkCostTinybars).toBe(966002200);
  expect(r.totals.earned).toBe(400);
  expect(r.totals.draw).toBe(r.totals.principal);
  expect(r.outsideFees).toBe(0);
  expect(r.independentPayers).toEqual([]);
  expect(() =>
    replayBooks(
      firstLoanBooks.slice(1),
      firstLoanPeriod.opening,
      firstLoanPeriod.closing,
    ),
  ).toThrow("Mirror closing");
  for (const line of firstLoanBooks)
    expect(
      new TextEncoder().encode(JSON.stringify(line)).length,
    ).toBeLessThanOrEqual(1024);
});
test("payment books deduplicate, isolate outside counterparties and charge the buyer exactly once", () => {
  const a = applicationPaymentBook(payment);
  const b = applicationPaymentBook({
    ...payment,
    counterparty: "independent",
    timestamp: "1796431525.412570750",
    transactionId: "0.0.3-1796431521-100000000",
  });
  const c = riskPaymentBook({
    ...payment,
    timestamp: "1796431526.412570750",
    transactionId: "0.0.3-1796431522-100000000",
  });
  const d = applicationPaymentBook({
    ...payment,
    counterparty: "unverified",
    timestamp: "1796431527.412570750",
    transactionId: "0.0.3-1796431523-100000000",
  });
  const r = replayBooks([a, b, c, d, c, b]);
  expect(r.independentPayers).toEqual([payment.payer]);
  expect(r.outsideFees).toBe(500);
  expect(r.inHouseFees).toBe(500);
  expect(r.unverifiedFees).toBe(500);
  expect(r.underwriterNetUSDC).toBe(1000);
  expect(r.totals.risk).toBe(500);
  expect(() =>
    replayBooks([
      a,
      riskPaymentBook({ ...payment, timestamp: "1796431528.412570750" }),
    ]),
  ).toThrow("used twice");
  expect(() => replayBooks([a, riskPaymentBook(payment)])).toThrow(
    "Conflicting",
  );
  expect(() =>
    replayBooks([a, { ...a, body: { ...a.body, amount: 499 } }]),
  ).toThrow("Conflicting");
  expect(() =>
    replayBooks([{ ...a, body: { ...a.body, asset: "HBAR" } }]),
  ).toThrow();
  expect(() =>
    applicationPaymentBook({ ...payment, transactionId: "bad" }),
  ).toThrow();
});
test("principal loss reduces income without another cash movement", () => {
  const r = replayBooks([book("loss", payment, { loanId: "1" })], {
    [payment.payer]: { USDC: 0, HBAR: 0 },
  });
  expect(r.balances[payment.payer]!.USDC).toBe(0);
  expect(r.loanClaimIncome).toBe(-500);
});
