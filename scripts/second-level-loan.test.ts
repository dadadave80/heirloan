import { expect, test } from "bun:test";
import { withinStageGrant } from "./fund-second-level";
import { grantCapTinybars, nextFeeCap } from "./second-level-loan";
import {
  childName,
  confirmedTokenLeg,
  executionFunding,
  feeCaps,
} from "./second-level-loan";
import { FixtureTransactions, type Signer } from "./fixture-transactions";
import type { JsonRpcProvider } from "ethers";
test("dedicated child name and bounded grant reserve both execution and repayment", () => {
  expect(childName("0.0.11739999")).toBe(
    "agent-11739999.applicant.seed.heirloan.eth",
  );
  expect(() => childName("0x1234")).toThrow();
  expect(executionFunding.borrowerTinybars).toBe(1275000000n);
  expect(executionFunding.borrowerTinybars + feeCaps.associate).toBe(
    1525000000n,
  );
  expect(executionFunding.sponsorTinybars).toBe(180000000n);
});
test("native subsidy, draw and repayment leg require a unique exact USDC transfer", () => {
  const row = {
    transaction_id: "0.0.3-1000000000-000000000",
    consensus_timestamp: "1000000001.000000000",
    nonce: 1,
    result: "SUCCESS",
    charged_tx_fee: 0,
    transfers: [],
    token_transfers: [
      { account: "0.0.41", token_id: "0.0.429274", amount: -1100 },
      { account: "0.0.42", token_id: "0.0.429274", amount: 1100 },
    ],
  };
  expect(confirmedTokenLeg([row], "0.0.41", "0.0.42", 1100)).toBe(row);
  for (const args of [
    [row, row],
    [{ ...row, result: "FAILED" }],
    [{ ...row, token_transfers: row.token_transfers.slice(0, 1) }],
  ])
    expect(() => confirmedTokenLeg(args, "0.0.41", "0.0.42", 1100)).toThrow();
  expect(() => confirmedTokenLeg([row], "0.0.99", "0.0.42", 1100)).toThrow();
});
test("fee cap rejects quotes before signing or submitting a fixture action", async () => {
  const rpc = {
    estimateGas: async () => 100_000n,
    getFeeData: async () => ({ gasPrice: 2_000_000_000_000n }),
    getBalance: async () => 10n ** 20n,
  } as unknown as JsonRpcProvider;
  const signer = {
    address: "0x0000000000000000000000000000000000000001",
  } as Signer;
  await expect(
    new FixtureTransactions(
      rpc,
      "/private/tmp/absent-heirloan-fixture-" + crypto.randomUUID(),
      true,
    ).send("blocked", signer, signer.address, "0x", 0n, 1n),
  ).rejects.toThrow("stage limit");
});

test("parent funding plus fees and cumulative stage charges cannot exceed 15 HBAR", () => {
  const tiny = 10n ** 10n;
  expect(() =>
    withinStageGrant((grantCapTinybars - 1n) * tiny, tiny),
  ).not.toThrow();
  expect(() => withinStageGrant(grantCapTinybars * tiny, tiny)).toThrow();
  expect(nextFeeCap("borrow", 1000000000n)).toBe(130000000n);
  expect(() => nextFeeCap("borrow", 1130000000n)).toThrow();
});

test("premium source must be an identified project account", async () => {
  const { inHousePremiumGrant } = await import("./second-level-loan");
  const receipt = {
    transaction_id: "0.0.4-1780000000-000000001",
    consensus_timestamp: "1780000001.000000001",
    nonce: 1,
    result: "SUCCESS",
    charged_tx_fee: 0,
    transfers: [],
    token_transfers: [
      { account: "0.0.11736783", token_id: "0.0.429274", amount: -100 },
      { account: "0.0.500", token_id: "0.0.429274", amount: 100 },
    ],
  };
  expect(inHousePremiumGrant([receipt], "0.0.500").donor).toBe("0.0.11736783");
  receipt.token_transfers[0]!.account = "0.0.999";
  expect(() => inHousePremiumGrant([receipt], "0.0.500")).toThrow("donor");
});

test("stage-3 cash window attributes the junior sponsor claim apart from seed treasury income", async () => {
  const { book, replayBooks } = await import("../agent/src/books");
  const seed = "0.0.11736783",
    sponsor = "0.0.11736454",
    borrower = "0.0.800001",
    vault = "0.0.11737004",
    payer = "0.0.800002";
  const link = { loanId: "2" };
  const line = (
    i: number,
    nonce: number,
    from: string,
    to: string,
    amount: number,
  ) => ({
    transactionId: "0.0.3-180000000" + i + "-000000000",
    nonce,
    timestamp: "180000000" + i + "." + String(nonce).padStart(9, "0"),
    payer: from,
    seller: to,
    amount,
    counterparty: "in-house" as const,
  });
  const records = [
    book("network", line(1, 0, sponsor, "network", 3), link),
    book("reserve", line(2, 0, borrower, vault, 300000000), link),
    book("reserve", line(3, 0, vault, payer, 300000000), link),
    book("draw", line(3, 1, vault, borrower, 1000), link),
    book("principal", line(4, 1, borrower, vault, 1000), link),
    book(
      "sponsor",
      { ...line(4, 1, borrower, vault, 20), beneficiary: sponsor },
      link,
    ),
    book(
      "retained",
      { ...line(4, 1, borrower, vault, 40), beneficiary: seed },
      link,
    ),
    book(
      "earned",
      { ...line(4, 1, borrower, vault, 40), beneficiary: borrower },
      link,
    ),
  ];
  const opening = {
    [seed]: { HBAR: 0, USDC: 1 },
    [sponsor]: { HBAR: 5, USDC: 0 },
    [borrower]: { HBAR: 300000000, USDC: 100 },
    [vault]: { HBAR: 0, USDC: 1000 },
    [payer]: { HBAR: 0, USDC: 0 },
  };
  const closing = {
    [seed]: { HBAR: 0, USDC: 1 },
    [sponsor]: { HBAR: 2, USDC: 0 },
    [borrower]: { HBAR: 0, USDC: 0 },
    [vault]: { HBAR: 0, USDC: 1100 },
    [payer]: { HBAR: 300000000, USDC: 0 },
  };
  const replay = replayBooks(records, opening, closing);
  expect(replay.underwriterNetUSDC).toBe(40);
  expect(replay.totals.sponsor).toBe(20);
  expect(replay.totals.earned).toBe(40);
  expect(replay.receivableByLoan["2"]).toBe(0);
  expect(replay.confirmedOutsideRevenue).toBe(0);
});

test("unrecorded child spending and excess funding cannot enter a stage opening", async () => {
  const { verifyChildCash } = await import("./second-level-loan");
  expect(() => verifyChildCash(1250000000n, 1250000000n, 0n)).not.toThrow();
  expect(() =>
    verifyChildCash(1250000000n, 1230000000n, 20000000n),
  ).not.toThrow();
  expect(() => verifyChildCash(1250000000n, 1229999999n, 20000000n)).toThrow(
    "outside",
  );
  expect(() => verifyChildCash(1250000000n, 1250000001n, 0n)).toThrow(
    "outside",
  );
});
test("each pre-window donor has its own funded expense, distinct from the operating seed", async () => {
  const { book, replayBooks } = await import("../agent/src/books");
  for (const donor of ["0.0.11736783", "0.0.11736454", "0.0.10499114"]) {
    const l = book(
      "prefund",
      {
        transactionId: "0.0.5-1800000000-000000000",
        timestamp: "1800000000.000000001",
        nonce: 1,
        counterparty: "in-house",
        amount: 100,
        payer: donor,
        seller: "0.0.800001",
        beneficiary: donor,
      },
      { loanId: "2" },
    );
    const before = {
      [donor]: { USDC: 100, HBAR: 0 },
      "0.0.800001": { USDC: 0, HBAR: 0 },
    };
    const after = {
      [donor]: { USDC: 0, HBAR: 0 },
      "0.0.800001": { USDC: 100, HBAR: 0 },
    };
    expect(replayBooks([l], before, after).underwriterNetUSDC).toBe(
      donor === "0.0.11736783" ? -100 : 0,
    );
    expect(replayBooks([]).totals.prefund).toBe(0);
    if (donor !== "0.0.11736783")
      expect(() =>
        replayBooks([{ ...l, body: { ...l.body, beneficiary: "0.0.8" } }]),
      ).toThrow("donor");
  }
});

test("a capped draw preserves the fee limit, 15% estimate cushion and funded repayment", async () => {
  const { drawGasLimit } = await import("./fixture-transactions");
  const quote = 2_532_946n,
    price = 2_000_000_000_000n;
  const available = 6_629_442_000_000_000_000n - 700_000_000_000_000_000n;
  const limit = drawGasLimit(
    quote,
    price,
    6_100_000_000_000_000_000n,
    available,
    7n * 10n ** 17n,
  );
  expect(limit * price).toBeLessThanOrEqual(available);
  expect(limit * 100n).toBeGreaterThanOrEqual(quote * 115n);
  expect(() =>
    drawGasLimit(
      quote,
      price,
      5_800_000_000_000_000_000n,
      available,
      7n * 10n ** 17n,
    ),
  ).toThrow("margin");
  expect(() =>
    drawGasLimit(
      quote,
      price,
      available,
      5_800_000_000_000_000_000n,
      7n * 10n ** 17n,
    ),
  ).toThrow("margin");
});

test("draw stops when the native repayment reference no longer fits the reserve", async () => {
  const { drawGasLimit } = await import("./fixture-transactions");
  expect(() =>
    drawGasLimit(
      2_532_946n,
      3_000_000_000_000n,
      10n ** 19n,
      10n ** 19n,
      7n * 10n ** 17n,
    ),
  ).toThrow("repayment reserve");
});

test("draw costing reads the actual configured repayment reserve", async () => {
  const { drawGasLimit } = await import("./fixture-transactions");
  expect(() =>
    drawGasLimit(
      2_532_946n,
      2_000_000_000_000n,
      10n ** 19n,
      10n ** 19n,
      600_000_000_000_000_000n,
    ),
  ).toThrow("repayment reserve");
});
