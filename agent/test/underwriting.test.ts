import { expect, test } from "bun:test";
import { decideUnderwriting, valueOneCheck, type UnderwritingInput } from "../src/underwriting";
import { estimateWithGroq } from "../src/groq";

const at = 1_800_000_000;
const applicationId = "0x" + "12".repeat(32);
const snapshot = {
  chainId: 296 as const,
  accountId: "0.0.12345",
  evmAddress: "0x" + "ab".repeat(20),
  blockNumber: 1234,
  consensusTimestamp: at + ".123456789",
  repaid: 1,
  defaulted: 0,
  active: 0,
};
const calibration = {
  id: "eval-1",
  defaultCases: 100,
  flaggedDefaults: 90,
  repayCases: 100,
  flaggedRepayments: 5,
};
const input: UnderwritingInput = {
  applicationId,
  snapshot,
  calibration,
  principal: 10000,
  termSeconds: 7200,
  decisionAt: at + 1,
  prior: {
    provider: "groq",
    model: "openai/gpt-oss-20b",
    requestId: "chatcmpl-test",
    priorBps: 1000,
    flagGivenDefaultBps: 9000,
    flagGivenRepayBps: 500,
  },
  risk: {
    freeCredit: 100000,
    edgeHeadroom: 100000,
    dailyRemaining: 500000,
    checkBudget: 1000,
    paused: false,
  },
  quote: { id: "quote-1", asset: "0.0.429274", price: 10, expiresAt: at + 120 },
};
const settled = {
  kind: "settled" as const,
  applicationId,
  quoteId: input.quote.id,
  asset: "0.0.429274",
  amount: 10,
  transactionId: "0.0.12345-1800000000-123456789",
  settledAt: at + 2,
};

test("coherent one-check valuation buys only above price, and the actual finding determines the action", () => {
  const open = decideUnderwriting(input);
  expect(open.action).toBe("buy-check");
  const { flag, clear } = open.check.outcomes;
  expect(flag.mass + clear.mass).toBe(100000000);
  expect(flag.defaultMass + clear.defaultMass).toBe(1000 * 10000);
  expect(decideUnderwriting(input, { ...settled, finding: "flag" }).action).toBe("decline");
  const cleared = decideUnderwriting(input, { ...settled, finding: "clear" });
  expect(cleared.action).toBe("lend");
  expect(cleared.check.spent).toBe(10);
  expect(decideUnderwriting(input, { ...settled, finding: "clear" })).toEqual(cleared);
  expect(decideUnderwriting(input, { ...settled, finding: null }).action).toBe("await-observation");
  expect(
    decideUnderwriting(input, {
      kind: "submitted",
      applicationId,
      quoteId: "quote-1",
    }).action,
  ).toBe("await-settlement");
  expect(() => decideUnderwriting(input, { ...settled, amount: 11, finding: "flag" })).toThrow();
});

test("known uninformative, impossible and overpriced findings cannot authorize a purchase", () => {
  const flat = { ...calibration, flaggedDefaults: 0, flaggedRepayments: 0 };
  const same = {
    ...input,
    calibration: flat,
    prior: { ...input.prior, flagGivenDefaultBps: 0, flagGivenRepayBps: 0 },
    quote: { ...input.quote, price: 0 },
  };
  const result = decideUnderwriting(same);
  expect(result.check.grossNumerator).toBe(0);
  expect(result.check.outcomes.flag.posterior).toBeNull();
  expect(result.action).not.toBe("buy-check");
  expect(() => decideUnderwriting(same, { ...settled, amount: 0, finding: "flag" })).toThrow("impossible");
  expect(decideUnderwriting({ ...input, quote: { ...input.quote, price: 2000 } }).action).not.toBe(
    "buy-check",
  );
  expect(decideUnderwriting({ ...input, principal: 1 }).action).not.toBe("buy-check");
});

test("expected value is bounded by perfect information across prior and sensor extremes", () => {
  for (const p of [0, 1, 1500, 5000, 9999, 10000]) {
    for (const flagD of [0, 2000, 5000, 9999, 10000]) {
      for (const flagR of [0, 2000, 5000, 9999, 10000]) {
        const gain = 123,
          loss = 2467;
        const v = valueOneCheck(p, gain, loss, flagD, flagR);
        const perfect = Math.min((10000 - p) * gain, p * loss) * 10000;
        expect(v.grossNumerator).toBeGreaterThanOrEqual(0);
        expect(v.grossNumerator).toBeLessThanOrEqual(perfect);
        expect(v.outcomes.flag.mass + v.outcomes.clear.mass).toBe(v.denominator);
        expect(v.outcomes.flag.defaultMass + v.outcomes.clear.defaultMass).toBe(p * 10000);
      }
    }
  }
});

test("strict indifference keeps the check unbought and declines the loan", () => {
  // L = 2 and retained gain = 2. A perfect check at prior 1/2 improves value by exactly 1.
  const exact = {
    ...input,
    principal: 2,
    prior: {
      ...input.prior,
      priorBps: 5000,
      flagGivenDefaultBps: 10000,
      flagGivenRepayBps: 0,
    },
    calibration: { ...calibration, flaggedDefaults: 100, flaggedRepayments: 0 },
    quote: { ...input.quote, price: 1 },
  };
  const record = decideUnderwriting(exact);
  expect(record.check.signedNow).toBe(0);
  expect(record.check.netNumerator).toBe(0);
  expect(record.action).toBe("decline");
  expect(decideUnderwriting({ ...exact, quote: { ...exact.quote, price: 0 } }).action).toBe("buy-check");
});

test("tier quotes exceed risk break-even and reconcile with the actual retained payoff", () => {
  for (const [repaid, defaulted, name] of [
    [0, 0, "thin"],
    [3, 0, "established"],
    [4, 1, "previousDefault"],
  ] as const) {
    const record = decideUnderwriting({
      ...input,
      snapshot: { ...snapshot, repaid, defaulted },
    });
    expect(record.tier).toBe(name);
    expect(record.protocolPremium * (10000 - record.tierDefaultBps)).toBeGreaterThan(
      record.principal * record.tierDefaultBps,
    );
    expect(record.gain + record.earnedCredit).toBe(record.interest);
    expect(record.interest - record.sponsorPremium).toBe(record.protocolPremium);
    expect(record.thinHistory).toBe(repaid + defaulted < 3);
  }
});

test("checks term, stale source, pause, caps, model/calibration agreement and input provenance", () => {
  for (const changed of [
    { principal: 100001 },
    { termSeconds: 0 },
    { decisionAt: at + 999 },
    { prior: { ...input.prior, flagGivenRepayBps: 100 } },
    { snapshot: { ...snapshot, chainId: 1 } },
    { calibration: { ...calibration, repayCases: 0 } },
  ]) {
    expect(() => decideUnderwriting({ ...input, ...changed } as UnderwritingInput)).toThrow();
  }
  expect(decideUnderwriting({ ...input, risk: { ...input.risk, paused: true } }).action).toBe("decline");
  expect(decideUnderwriting({ ...input, risk: { ...input.risk, dailyRemaining: 0 } }).action).toBe("decline");
});

test("Groq adapter validates complete numeric JSON and refuses a paid plan before making a request", async () => {
  const config = { plan: "free" as const, apiKey: "fixture" };
  const good = {
    priorBps: 1000,
    flagGivenDefaultBps: 9000,
    flagGivenRepayBps: 500,
  };
  const response = (content: unknown) =>
    Response.json({
      id: "chatcmpl-test",
      model: "openai/gpt-oss-20b",
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify(content) },
        },
      ],
    });
  let calls = 0;
  const mock = async (url: URL | string | Request, init?: RequestInit) => {
    calls++;
    expect(String(url)).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(init?.redirect).toBe("error");
    return response(good);
  };
  expect(await estimateWithGroq(config, snapshot, input.termSeconds, calibration, mock)).toEqual(input.prior);
  await expect(
    estimateWithGroq({ ...config, plan: "paid" } as never, snapshot, input.termSeconds, calibration, mock),
  ).rejects.toThrow("free");
  expect(calls).toBe(1);
  for (const bad of [
    { ...good, priorBps: "1000" },
    { ...good, flagGivenDefaultBps: 5000 },
    { ...good, action: "lend" },
    {},
  ]) {
    await expect(
      estimateWithGroq(config, snapshot, 7200, calibration, async () => response(bad)),
    ).rejects.toThrow();
  }
  await expect(
    estimateWithGroq(config, snapshot, 7200, calibration, async () => new Response(null, { status: 429 })),
  ).rejects.toThrow("429");
});
