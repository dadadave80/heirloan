import { calibrate, drawCase, random, world } from "./calibration";
import {
  calibratedLikelihoods,
  decideUnderwriting,
  valueOneCheck,
  type UnderwritingInput,
} from "../underwriting";

const policies = ["never", "always", "confidence", "diva"] as const;
type Policy = (typeof policies)[number];
const seeds = { calibration: 0xc411b, evaluation: 0xe7a1 };
export function evaluate(price = 500, relation = world, cases = 10_000) {
  const rng = random(seeds.evaluation),
    calibration = calibrate(),
    rates = calibratedLikelihoods(calibration);
  const baseline: UnderwritingInput = {
    applicationId: "0x" + "a".repeat(64),
    snapshot: {
      chainId: 296,
      accountId: "0.0.1",
      evmAddress: "0x" + "1".repeat(40),
      blockNumber: 1,
      consensusTimestamp: "1800000000.000000000",
      repaid: 0,
      defaulted: 0,
      active: 0,
    },
    termSeconds: 7200,
    principal: 100_000,
    calibration,
    prior: {
      model: "known-stratum-risk",
      provider: "simulation",
      requestId: "eval",
      priorBps: 0,
      ...rates,
    },
    decisionAt: 1_800_000_000,
    risk: {
      freeCredit: 100_000,
      edgeHeadroom: 100_000,
      dailyRemaining: 100_000,
      checkBudget: 1_000,
      paused: false,
    },
    quote: { asset: "0.0.429274", id: "eval", price, expiresAt: 1_800_000_120 },
  };
  const totals = Object.fromEntries(
    policies.map((k) => [
      k,
      {
        bought: 0,
        costUnits: 0,
        netUnits: 0,
        expectedRegretUnits: 0,
        correct: 0,
        brier: 0,
        changed: 0,
        unneeded: 0,
        bins: Array.from({ length: 10 }, () => ({
          n: 0,
          observed: 0,
          predicted: 0,
        })),
      },
    ]),
  ) as Record<
    Policy,
    {
      bought: number;
      costUnits: number;
      netUnits: number;
      expectedRegretUnits: number;
      correct: number;
      brier: number;
      changed: number;
      unneeded: number;
      bins: { n: number; observed: number; predicted: number }[];
    }
  >;
  let defaults = 0,
    flagged = 0,
    flaggedDefaults = 0;
  for (let i = 0; i < cases; i++) {
    const c = drawCase(rng, relation);
    defaults += Number(c.defaulted);
    flagged += Number(c.finding === "flag");
    flaggedDefaults += Number(c.defaulted && c.finding === "flag");
    const input = {
      ...baseline,
      prior: { ...baseline.prior, priorBps: c.priorBps },
    };
    const d = decideUnderwriting(input);
    const truth = valueOneCheck(
      c.priorBps,
      d.gain,
      d.loss,
      Math.round(relation.newGivenDefault * 10_000),
      Math.round(relation.newGivenRepay * 10_000),
    );
    const optimal =
      (Math.max(0, truth.signedNow) +
        Math.max(0, truth.grossNumerator - price * truth.denominator)) /
      truth.denominator;
    for (const policy of policies) {
      const s = totals[policy];
      // Fixed confidence heuristic: buy unless confidence of the most probable outcome reaches 90%.
      const buy =
        policy === "always" ||
        (policy === "confidence" &&
          Math.max(c.priorBps, 10000 - c.priorBps) < 9000) ||
        (policy === "diva" && d.action === "buy-check");
      const p = buy
        ? d.check.outcomes[c.finding].posterior!
        : c.priorBps / 10_000;
      const without = d.check.signedNow > 0;
      const lend = buy ? d.check.outcomes[c.finding].signedGain > 0 : without;
      const utility = buy
        ? (d.check.outcomes.flag.signedGain > 0
            ? truth.outcomes.flag.signedGain
            : 0) +
          (d.check.outcomes.clear.signedGain > 0
            ? truth.outcomes.clear.signedGain
            : 0)
        : without
          ? truth.signedNow
          : 0;
      s.expectedRegretUnits +=
        optimal - (utility / truth.denominator - (buy ? price : 0));
      if (buy) {
        s.bought++;
        s.costUnits += price;
        if (lend !== without) s.changed++;
        else s.unneeded++;
      }
      s.netUnits +=
        (lend ? (c.defaulted ? -d.loss : d.gain) : 0) - (buy ? price : 0);
      s.correct += Number(p >= 0.5 === c.defaulted);
      s.brier += (p - Number(c.defaulted)) ** 2;
      const bin = s.bins[Math.min(9, Math.floor(p * 10))]!;
      bin.n++;
      bin.observed += Number(c.defaulted);
      bin.predicted += p;
    }
  }
  const round = (v: number) => Number(v.toFixed(5));
  return {
    seeds,
    cases,
    price,
    relation,
    defaults,
    flagged,
    flaggedDefaults,
    calibration,
    policies: policies.map((policy) => {
      const s = totals[policy];
      return {
        policy,
        purchaseRate: s.bought / cases,
        costUnits: s.costUnits,
        netUnits: s.netUnits,
        expectedRegretPerCase: round(s.expectedRegretUnits / cases),
        accuracy: round(s.correct / cases),
        brier: round(s.brier / cases),
        calibrationError: round(
          s.bins.reduce(
            (sum, b) => sum + Math.abs(b.predicted - b.observed),
            0,
          ) / cases,
        ),
        changedDecisions: s.changed,
        purchasesWithoutDecisionChange: s.unneeded,
      };
    }),
  };
}
if (import.meta.main)
  console.log(
    JSON.stringify(
      {
        base: evaluate(),
        expensive: evaluate(1_000),
        weaker: evaluate(500, { newGivenDefault: 0.55, newGivenRepay: 0.35 }),
        uninformative: evaluate(500, {
          newGivenDefault: 0.2,
          newGivenRepay: 0.2,
        }),
      },
      null,
      2,
    ),
  );
