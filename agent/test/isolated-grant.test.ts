import { expect, test } from "bun:test";
import { book, isolatedCapitalGrantBooks, replayBooks } from "../src/books";

test("isolated seed funding reconciles once as capital contributed by hbar1", () => {
  const pair = isolatedCapitalGrantBooks();
  const donor = "0.0.10499114",
    seed = "0.0.11736783";
  const opening = {
    [donor]: { USDC: 41000, HBAR: 6968052 },
    [seed]: { USDC: 9000, HBAR: 0 },
  };
  const closing = {
    [donor]: { USDC: 0, HBAR: 0 },
    [seed]: { USDC: 50000, HBAR: 0 },
  };
  const result = replayBooks(
    [...pair, ...pair],
    opening,
    closing,
    "0.0.11742863",
  );
  expect(result.balances).toEqual(closing);
  expect(result.underwriterNetUSDC).toBe(0);
  expect(result.confirmedOutsideRevenue).toBe(0);
  expect(result.totals.capital).toBe(0);
  expect(result.totals.capitalGrant).toBe(41000);
  expect(result.totals.network).toBe(6968052);
  expect(() => replayBooks(pair)).toThrow();
});

test("the isolated funding records bind the exact receipt, roles and amounts", () => {
  for (const record of isolatedCapitalGrantBooks()) {
    for (const edit of [
      { fixture: undefined },
      { timestamp: "1796461467.799432930" },
      { seller: "0.0.12" },
      { payer: "0.0.12" },
      { amount: 1 },
      { nonce: 2 },
      { leg: 0 },
      { counterparty: "independent" as const },
    ])
      expect(() =>
        book(record.body.kind, { ...record.body, ...edit }),
      ).toThrow();
    expect(() => book("gasFunding", record.body)).toThrow();
    expect(() =>
      book(record.body.kind, record.body, { loanId: "1" }),
    ).toThrow();
  }
});
