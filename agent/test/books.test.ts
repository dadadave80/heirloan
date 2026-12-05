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
  seller: "0.0.11736783",
  counterparty: "in-house",
};
test("offline replay agrees with the four saved historical balance snapshots", () => {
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
test("native payment replay binds transaction, direction and named account affiliation", () => {
  const a = applicationPaymentBook(payment),
    b = applicationPaymentBook({
      ...payment,
      payer: "0.0.21",
      counterparty: "independent",
      timestamp: "1796431525.412570750",
      transactionId: "0.0.3-1796431521-100000000",
    });
  const c = riskPaymentBook({
    ...payment,
    payer: payment.seller,
    seller: "0.0.12",
    timestamp: "1796431526.412570750",
    transactionId: "0.0.3-1796431522-100000000",
  });
  const d = applicationPaymentBook({
    ...payment,
    payer: "0.0.13",
    counterparty: "unverified",
    timestamp: "1796431527.412570750",
    transactionId: "0.0.3-1796431523-100000000",
  });
  const r = replayBooks([a, b, c, d, c, b]);
  expect(r.independentPayers).toEqual(["0.0.21"]);
  expect(r.outsideFees).toBe(500);
  expect(r.inHouseFees).toBe(500);
  expect(r.unverifiedFees).toBe(500);
  expect(r.underwriterNetUSDC).toBe(1000);
  expect(r.confirmedOutsideRevenue).toBe(500);
  expect(() =>
    replayBooks([a, { ...b, body: { ...b.body, payer: payment.payer } }]),
  ).toThrow("affiliation");
  expect(() => replayBooks([riskPaymentBook(payment)])).toThrow("paid by");
  expect(() =>
    replayBooks([
      a,
      applicationPaymentBook({ ...payment, timestamp: "1796431529.412570750" }),
    ]),
  ).toThrow("used twice");
  expect(() =>
    replayBooks([a, { ...a, body: { ...a.body, amount: 499 } }]),
  ).toThrow("Conflicting replay");
  expect(() =>
    replayBooks(
      [a],
      { [payment.seller]: { USDC: 0, HBAR: 0 } },
      { [payment.seller]: { USDC: 500, HBAR: 0 } },
    ),
  ).toThrow("scope");
});
test("receivables bind reductions to the same loan and borrower", () => {
  const draw = firstLoanBooks.find((r) => r.body.kind === "draw")!;
  const loss = book(
    "loss",
    {
      ...draw.body,
      beneficiary: "0.0.11736783",
      timestamp: "1796431999.100000000",
      transactionId: "0.0.3-1796431999-000000000",
    },
    { loanId: "1" },
  );
  expect(() => replayBooks([loss])).toThrow("prior loan");
  expect(() => replayBooks([...firstLoanBooks, loss])).toThrow("prior loan");
  expect(replayBooks([draw, loss]).loanClaimIncome).toBe(-10000);
  expect(replayBooks([draw, loss]).receivableByLoan["1"]).toBe(0);
  expect(() =>
    replayBooks([draw, { ...loss, body: { ...loss.body, seller: "0.0.40" } }]),
  ).toThrow("borrower");
  expect(() => book("loss", loss.body)).toThrow();
});
test("explicit receipt nonce and leg support atomic multi-leg movements", () => {
  const fields = { ...payment, nonce: 1, leg: 0 };
  const x = book("gasFunding", fields),
    y = book("gasFunding", { ...fields, leg: 1, seller: "0.0.55" });
  expect(replayBooks([x, y]).totals.gasFunding).toBe(1000);
  expect(() =>
    replayBooks([
      x,
      book("gasFunding", { ...fields, timestamp: "1796431529.412570750" }),
    ]),
  ).toThrow("used twice");
});

import snapshot from "./fixtures/first-loan-mirror.json";
import { verifyFirstLoanMirror } from "../../scripts/first-loan-books";
test("Mirror verifier checks separately captured native responses, including child nonces, scope and absent payer", async () => {
  let badNonce = false;
  const stub = (async (url: string) => {
    const u = new URL(url),
      id = u.pathname.split("/").at(-1)!;
    if (u.pathname.includes("/accounts/")) {
      const label =
        u.searchParams.get("timestamp") === "lte:" + firstLoanPeriod.start
          ? "start"
          : "end";
      const data =
        snapshot.observations[
          (id + ":" + label) as keyof typeof snapshot.observations
        ];
      return data
        ? Response.json({ balance: data })
        : new Response(null, { status: 404 });
    }
    const who = u.searchParams.get("account.id");
    const transactions = Object.values(snapshot.transactions).filter((r) =>
      [...r.transfers, ...r.token_transfers].some((t) => t.account === who),
    );
    return Response.json({
      transactions: transactions.map((tx) =>
        badNonce ? { ...tx, nonce: 99 } : tx,
      ),
      links: { next: null },
    });
  }) as typeof fetch;
  expect(await verifyFirstLoanMirror(stub)).toEqual({
    accountCount: 4,
    transactionCount: 15,
    bookLines: 22,
  });
  badNonce = true;
  await expect(verifyFirstLoanMirror(stub)).rejects.toThrow(
    "Missing settled transaction",
  );
  const absent = firstLoanPeriod.opening["0.0.11737219"];
  absent.HBAR = 1;
  try {
    await expect(verifyFirstLoanMirror(stub)).rejects.toThrow(
      "Nonzero opening",
    );
  } finally {
    absent.HBAR = 0;
  }
});

test("single seed income includes sponsored in-house fees, independent fees and mixed loan claims", () => {
  const seed = "0.0.11736783",
    vault = "0.0.11737004",
    internal = "0.0.11736454",
    independent = "0.0.51";
  const tx = (n: number) => ({
    transactionId: "0.0.3-179643200" + n + "-000000000",
    timestamp: "179643200" + n + ".000000000",
  });
  const subsidy = book("applicationSubsidy", {
    ...tx(1),
    payer: seed,
    seller: internal,
    amount: 1000,
    counterparty: "in-house",
  });
  const back = applicationPaymentBook({
    ...payment,
    ...tx(2),
    payer: internal,
    seller: seed,
    amount: 1000,
    counterparty: "in-house",
  });
  const outside = applicationPaymentBook({
    ...payment,
    ...tx(3),
    payer: independent,
    seller: seed,
    amount: 525,
    counterparty: "independent",
  });
  const draw = book(
    "draw",
    {
      ...tx(4),
      payer: vault,
      seller: independent,
      amount: 500,
      counterparty: "independent",
    },
    { loanId: "2" },
  );
  const premium = book(
    "sponsor",
    {
      ...tx(5),
      payer: independent,
      seller: vault,
      beneficiary: seed,
      amount: 65,
      counterparty: "independent",
    },
    { loanId: "2" },
  );
  const otherClaim = book(
    "retained",
    {
      ...tx(5),
      payer: independent,
      seller: vault,
      beneficiary: "0.0.52",
      amount: 20,
      counterparty: "independent",
    },
    { loanId: "2" },
  );
  const r = replayBooks([
    ...firstLoanBooks,
    subsidy,
    back,
    outside,
    draw,
    premium,
    otherClaim,
    back,
  ]);
  expect(r.underwriterNetUSDC).toBe(-400 + 525 + 65);
  expect(r.confirmedOutsideRevenue).toBe(525 + 65);
  expect(r.inHouseFees).toBe(1000);
  expect(r.totals.applicationSubsidy).toBe(1000);
  expect(r.loanClaimIncome).toBe(665);
  expect(r.independentInterest).toBe(65);
  expect(() =>
    replayBooks([
      book("applicationSubsidy", { ...subsidy.body, payer: independent }),
    ]),
  ).toThrow("Subsidy");
});

test("a scheduled native receipt can share the scheduling transaction ID and child nonce", () => {
  const evidence = {
    transactionId: "0.0.7314364-1796431514-002569833",
    timestamp: "1796431518.800788582",
    nonce: 54,
    payer: "0.0.11737219",
    seller: "network",
    amount: 1,
    counterparty: "in-house" as const,
  };
  const creation = book("network", evidence, { loanId: "1" });
  const later = {
    ...evidence,
    timestamp: "1796438725.027004208",
    amount: 6229140,
  };
  const callback = book(
    "network",
    { ...later, scheduled: true },
    { loanId: "1" },
  );
  expect(replayBooks([creation, callback, callback]).networkCostTinybars).toBe(
    6229141,
  );
  expect(() =>
    replayBooks([creation, book("network", later, { loanId: "1" })]),
  ).toThrow();
});

test("an isolated deployment may reuse a public loan ID without merging receivables or default losses", () => {
  const vault = "0.0.888",
    seed = "0.0.11736783",
    borrower = "0.0.777";
  const fields = {
    fixture: "isolated-breaker" as const,
    counterparty: "in-house" as const,
    transactionId: "0.0.9-1796450000-000000001",
    timestamp: "1796450001.000000001",
    nonce: 1,
    payer: vault,
    seller: borrower,
    amount: 50000,
  };
  const draw = book("draw", fields, { loanId: "1" });
  const loss = book(
    "loss",
    {
      ...fields,
      transactionId: "0.0.9-1796450000-000000002",
      timestamp: "1796450002.000000002",
      scheduled: true,
      beneficiary: seed,
    },
    { loanId: "1" },
  );
  const isolated = replayBooks([draw, loss], {}, undefined, vault);
  expect(isolated.totals.loss).toBe(50000);
  expect(isolated.underwriterNetUSDC).toBe(-50000);
  const own = [draw, loss].map((r) =>
    book(r.body.kind, { ...r.body, seller: seed }, { loanId: "1" }),
  );
  const capital = book("capital", {
    ...fields,
    seller: vault,
    payer: seed,
    transactionId: "0.0.9-1796440000-000000001",
    timestamp: "1796440001.000000001",
  });
  expect(
    replayBooks([capital, ...own], {}, undefined, vault).underwriterNetUSDC,
  ).toBe(0);
  expect(() =>
    replayBooks(
      [book("capital", { ...capital.body, seller: "0.0.777" })],
      {},
      undefined,
      vault,
    ),
  ).toThrow("isolated vault");
  expect(isolated.confirmedOutsideRevenue).toBe(0);
  expect(() => replayBooks([draw, loss])).toThrow("perimeter");
  expect(() =>
    replayBooks([draw, loss], {}, undefined, "0.0.11737004"),
  ).toThrow("vault");
  expect(() =>
    book("draw", { ...fields, counterparty: "independent" }, { loanId: "1" }),
  ).toThrow();
});
