// Plain, one-check DIVA (Lee et al., §3.3) for direct seed sponsorship on chain 296.
const BPS = 10_000;
const MASS = BPS * BPS;
export const DEMO_POLICY = {
  version: "hedera-seed-diva-v1",
  termSeconds: 7_200,
  maxPrincipal: 100_000,
  maxCheckSpend: 1_000,
  maxSnapshotAgeSeconds: 300,
  marginBps: 100,
  tierDefaultBps: { thin: 1000, established: 300, previousDefault: 2000 },
} as const;

export type MirrorSnapshot = {
  chainId: 296;
  accountId: string;
  evmAddress: string;
  blockNumber: number;
  consensusTimestamp: string;
  repaid: number;
  defaulted: number;
  active: number;
};
export type Calibration = {
  id: string;
  defaultCases: number;
  flaggedDefaults: number;
  repayCases: number;
  flaggedRepayments: number;
};
export type Prior = {
  provider: "groq" | "simulation";
  model: string;
  requestId: string;
  priorBps: number;
  flagGivenDefaultBps: number;
  flagGivenRepayBps: number;
};
export type UnderwritingInput = {
  applicationId: string;
  snapshot: MirrorSnapshot;
  calibration: Calibration;
  prior: Prior;
  principal: number;
  termSeconds: number;
  decisionAt: number;
  risk: {
    freeCredit: number;
    edgeHeadroom: number;
    dailyRemaining: number;
    checkBudget: number;
    paused: boolean;
  };
  quote: { id: string; asset: "0.0.429274"; price: number; expiresAt: number };
};
type Finding = "flag" | "clear";
export type CheckState =
  | { kind: "unbought" }
  | { kind: "submitted"; applicationId: string; quoteId: string }
  | {
      kind: "settled";
      applicationId: string;
      quoteId: string;
      transactionId: string;
      settledAt: number;
      asset: string;
      amount: number;
      finding: Finding | null;
    };

function valid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function integer(x: number, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(x) && x >= 0 && x <= max;
}
const identifier = (s: string) => typeof s === "string" && /^[\w./:-]{1,128}$/.test(s);

export function validateSnapshot(s: MirrorSnapshot, termSeconds: number) {
  valid(termSeconds === DEMO_POLICY.termSeconds, "Unsupported term for the pricing horizon");
  valid(
    s.chainId === 296 &&
      /^0\.0\.[1-9]\d*$/.test(s.accountId) &&
      /^0x[0-9a-fA-F]{40}$/.test(s.evmAddress) &&
      !/^0x0{40}$/i.test(s.evmAddress) &&
      integer(s.blockNumber) &&
      s.blockNumber > 0 &&
      /^\d{1,11}\.\d{9}$/.test(s.consensusTimestamp) &&
      integer(s.repaid) &&
      integer(s.defaulted) &&
      integer(s.active, 1),
    "Invalid Hedera testnet Mirror snapshot",
  );
}

export function calibratedLikelihoods(c: Calibration) {
  // The bound preserves exact integer arithmetic when converting sample counts to basis points.
  valid(
    identifier(c.id) &&
      integer(c.defaultCases, 1_000_000_000) &&
      c.defaultCases > 0 &&
      integer(c.repayCases, 1_000_000_000) &&
      c.repayCases > 0 &&
      integer(c.flaggedDefaults, c.defaultCases) &&
      integer(c.flaggedRepayments, c.repayCases),
    "Invalid or empty calibration strata",
  );
  return {
    flagGivenDefaultBps: Math.round((c.flaggedDefaults * BPS) / c.defaultCases),
    flagGivenRepayBps: Math.round((c.flaggedRepayments * BPS) / c.repayCases),
  };
}

export function valueOneCheck(
  priorBps: number,
  gain: number,
  loss: number,
  flagDefault: number,
  flagRepay: number,
) {
  valid(
    [priorBps, flagDefault, flagRepay].every((p) => integer(p, BPS)) &&
      integer(gain, DEMO_POLICY.maxPrincipal) &&
      integer(loss, DEMO_POLICY.maxPrincipal) &&
      loss > 0,
    "Invalid probability or payoff",
  );
  function outcome(d: number, h: number) {
    const defaultMass = priorBps * d,
      repayMass = (BPS - priorBps) * h,
      mass = defaultMass + repayMass;
    const signedGain = repayMass * gain - defaultMass * loss;
    return {
      mass,
      defaultMass,
      posterior: mass === 0 ? null : defaultMass / mass,
      signedGain,
    };
  }
  const flag = outcome(flagDefault, flagRepay),
    clear = outcome(BPS - flagDefault, BPS - flagRepay);
  const signedNow = flag.signedGain + clear.signedGain;
  // Each signedGain already includes the observation probability. Division is for display only.
  const grossNumerator =
    Math.max(0, flag.signedGain) + Math.max(0, clear.signedGain) - Math.max(0, signedNow);
  return {
    denominator: MASS,
    signedNow,
    grossNumerator,
    outcomes: { flag, clear },
  };
}

export function decideUnderwriting(input: UnderwritingInput, state: CheckState = { kind: "unbought" }) {
  const { snapshot, calibration, prior, principal, termSeconds, decisionAt, risk, quote } = input;
  validateSnapshot(snapshot, termSeconds);
  valid(
    /^0x[0-9a-f]{64}$/i.test(input.applicationId) && !/^0x0{64}$/i.test(input.applicationId),
    "Invalid application ID",
  );
  const observedAt = Number(snapshot.consensusTimestamp.split(".")[0]);
  valid(
    integer(decisionAt) &&
      decisionAt >= observedAt &&
      decisionAt - observedAt <= DEMO_POLICY.maxSnapshotAgeSeconds,
    "Stale or future Mirror snapshot",
  );
  valid(integer(principal, DEMO_POLICY.maxPrincipal) && principal > 0, "Principal outside the testnet cap");
  valid(
    typeof risk.paused === "boolean" &&
      [risk.freeCredit, risk.edgeHeadroom, risk.dailyRemaining, risk.checkBudget].every((x) => integer(x)),
    "Invalid on-chain risk limits",
  );
  valid(
    quote.asset === "0.0.429274" &&
      identifier(quote.id) &&
      integer(quote.price, DEMO_POLICY.maxPrincipal) &&
      integer(quote.expiresAt) &&
      quote.expiresAt > decisionAt,
    "Invalid or expired test USDC check quote",
  );
  const rates = calibratedLikelihoods(calibration);
  valid(
    (prior.provider === "groq" || prior.provider === "simulation") &&
      identifier(prior.model) &&
      identifier(prior.requestId) &&
      integer(prior.priorBps, BPS) &&
      prior.flagGivenDefaultBps === rates.flagGivenDefaultBps &&
      prior.flagGivenRepayBps === rates.flagGivenRepayBps,
    "Invalid model estimate or calibration mismatch",
  );
  valid(["unbought", "submitted", "settled"].includes(state.kind), "Unrecognized check state");
  if (state.kind !== "unbought")
    valid(
      state.applicationId === input.applicationId && state.quoteId === quote.id,
      "Check belongs to another application or quote",
    );
  if (state.kind === "settled")
    valid(
      state.asset === quote.asset &&
        state.amount === quote.price &&
        integer(state.settledAt) &&
        state.settledAt >= decisionAt &&
        state.settledAt <= quote.expiresAt &&
        /^0\.0\.\d+-\d+-\d{9}$/.test(state.transactionId) &&
        (state.finding === null || state.finding === "flag" || state.finding === "clear"),
      "Invalid settled check evidence",
    );

  const tier = snapshot.defaulted > 0 ? "previousDefault" : snapshot.repaid >= 3 ? "established" : "thin";
  const tierDefaultBps = DEMO_POLICY.tierDefaultBps[tier];
  const premiumTarget =
    Math.ceil((principal * tierDefaultBps) / (BPS - tierDefaultBps)) +
    Math.ceil((principal * DEMO_POLICY.marginBps) / BPS);
  const interest = Math.ceil((premiumTarget * 5) / 4),
    sponsorPremium = Math.floor(interest / 5);
  const protocolPremium = interest - sponsorPremium,
    earnedCredit = Math.floor(protocolPremium / 2);
  const gain = interest - earnedCredit;
  const value = valueOneCheck(
    prior.priorBps,
    gain,
    principal,
    rates.flagGivenDefaultBps,
    rates.flagGivenRepayBps,
  );
  const netNumerator = value.grossNumerator - quote.price * MASS;
  const spent = state.kind === "settled" ? state.amount : 0;
  let signedGain = value.signedNow;
  let beliefAtDecision = prior.priorBps / BPS;
  if (state.kind === "settled" && state.finding !== null) {
    const observed = value.outcomes[state.finding];
    valid(observed.mass > 0, "Paid check returned an impossible finding; reconcile the vendor response");
    signedGain = observed.signedGain;
    beliefAtDecision = observed.defaultMass / observed.mass;
  }
  let action: "lend" | "decline" | "buy-check" | "await-settlement" | "await-observation";
  let reason: string;
  if (state.kind === "submitted") {
    action = "await-settlement";
    reason = "Reconcile the existing payment attempt.";
  } else if (state.kind === "settled" && state.finding === null) {
    action = "await-observation";
    reason = "Payment settled; the supplier finding is pending.";
  } else if (
    risk.paused ||
    snapshot.active !== 0 ||
    principal > Math.min(risk.freeCredit, risk.edgeHeadroom, risk.dailyRemaining)
  ) {
    action = "decline";
    reason = "New credit exceeds the available limits, an active loan exists, or risk is paused.";
  } else if (
    state.kind === "unbought" &&
    netNumerator > 0 &&
    quote.price <= Math.min(risk.checkBudget, DEMO_POLICY.maxCheckSpend)
  ) {
    action = "buy-check";
    reason = "Expected improvement exceeds the quoted cost within the testnet spending cap.";
  } else {
    action = signedGain > 0 ? "lend" : "decline";
    reason =
      signedGain > 0
        ? "Lending has positive expected value."
        : "Lending has zero or negative expected value.";
  }
  return {
    v: 1,
    type: "decision" as const,
    policyVersion: DEMO_POLICY.version,
    applicationId: input.applicationId,
    decisionAt,
    snapshot,
    calibration,
    prior,
    risk,
    quote,
    termSeconds,
    principal,
    tier,
    tierDefaultBps,
    marginBps: DEMO_POLICY.marginBps,
    interest,
    sponsorPremium,
    protocolPremium,
    earnedCredit,
    gain,
    loss: principal,
    beliefAtDecision,
    check: { ...value, netNumerator, spent, state },
    action,
    reason,
    thinHistory: snapshot.repaid + snapshot.defaulted < 3,
  };
}
export type UnderwritingDecision = ReturnType<typeof decideUnderwriting>;
