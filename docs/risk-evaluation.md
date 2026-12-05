# In-house risk check and offline evaluation

The in-house vendor charges test USDC for one observation of a public Hedera account. A flag means the account was less than 14 days old at the payment's consensus timestamp. At exactly 14 days the finding is clear. It compares timestamps at nanosecond precision. Mirror must return the requested native ID, matching EVM address, a creation timestamp, and a live account. An outage, missing history or mismatched binding leaves the finding pending. ENS binding is checked separately by the applicant intake.

As a read-only example, account 0.0.10499114 has creation timestamp 1789210240.758393341. At its observed transaction timestamp 1796431326.246178261 the age rule returns clear. This example establishes that the required timestamp is available. Loan outcomes and real-world predictive accuracy remain unmeasured. Account age can reflect a new wallet, a transfer of control or deliberately aged accounts. [Public testnet account](https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.10499114) · [Mirror REST API](https://github.com/hiero-ledger/hiero-mirror-node/blob/main/docs/rest/README.md)

## Paid service

The Worker accepts POST /risk-check with applicationId, name, account and accountId. The 402 response supplies one exact Hedera testnet USDC offer and a required memo. The native memo hashes an ordered array containing the application ID, normalized name, lowercase EVM address and native account ID. The signature binds the asset, buyer, seller, fee payer, amount and memo. The vendor accepts the configured underwriter as buyer. Its distinct seller account is also **in-house**. The buyer and seller must be associated with native test USDC (0.0.429274). Operator settings are RISK_ORIGIN (fixed HTTPS origin), RISK_PRICE_UNITS (1–1,000, units of one millionth of a test USDC), RISK_SELLER and APPLICATION_SELLER. No service signing key is required by the seller.

After verification, private SQLite storage reserves the application and native transaction together. The first handler submits the native payment once. Identical proof retries reconcile the reserved transaction against Mirror. A confirmed match enables the age query. Its input timestamps and returned finding are retained privately. Replaying a paid request returns the stored JSON with applicationId, transactionId and finding. The vendor returns 202 while settlement is pending, 503 on an upstream outage, and 409 for conflicting proofs or a failed or expired payment. A crash after reservation but before submission can leave the request unpaid and expired. Reconcile that recorded transaction before any operator recovery. The vendor never automatically signs a replacement payment.

## Reproduce the demonstration

Run `bun agent/src/risk/evaluation.ts` to print the calibration counts, evaluation ground truth and all four scenario tables as JSON. Run `bun test agent/test/risk.test.ts` to reproduce the counts and test the shared age function, payment fields, and SQLite restart behavior. Buy and decline decisions use the plain one-check DIVA payoffs. [DIVA §3](https://arxiv.org/html/2610.32181v1#S3)

The synthetic generator draws one of five equally likely default-risk strata (1%, 4%, 8%, 16%, 35%) and then draws the latent default outcome with that probability. The prior supplied to every policy is the true stratum probability. Conditional on default, the base world assigns a 75% chance of an age below 14 days. Conditional on repayment it assigns a 20% chance. Within its age band it samples age uniformly in seconds (0–14 days or 14–364 days), constructs a creation timestamp, and applies the vendor's actual age function. These assumptions create the association being measured. They provide no empirical estimate of Hedera users' creditworthiness. The evaluation models neither Groq estimation error nor realized mainnet capital losses.

The separate 20,000-case calibration sample (Mulberry32 seed 803099) flagged 1,907 of 2,576 defaults and 3,509 of 17,424 repayments. The corresponding production demo inputs are 7,403 and 2,014 basis points after rounding. All policies share 10,000 fresh held-out cases (seed 59297). The base held-out sample contained 1,279 defaults and 2,683 flags including 926 defaults.

Every case uses the thin-history tier, 100,000 units principal, normal guardrails, and a price of 500 units unless otherwise stated. The fixed-confidence baseline buys when the more probable outcome has probability below 90%. Other baselines always buy or never buy. Lending uses positive expected payoff at the shared offer terms. Net utility sums realized sponsor/treasury gains, principal losses and every purchase cost. Regret per case is expected utility below an oracle with the true stratum prior and scenario likelihoods, facing the same price and one-check opportunity. Classification accuracy uses default probability ≥50%; the Brier score averages squared probability error, and calibration error uses ten equal-width probability bins weighted by sample share. Oracle regret uses expected utilities; net utility uses realized outcomes.

| Base policy | Purchase rate | Total cost (units) | Net utility (units) | Expected regret/case (units) | Accuracy | Brier | Calibration error |
|---|---:|---:|---:|---:|---:|---:|---:|
| Never buy | 0% | 0 | 26,896,892 | 1,245.08 | 87.21% | .09627 | .00206 |
| Always buy | 100% | 5,000,000 | 34,756,376 | 199.80 | 89.86% | .07697 | .00259 |
| Fixed confidence | 40.37% | 2,018,500 | 28,523,548 | 1,021.62 | 89.86% | .07884 | .00303 |
| Plain DIVA | 60.04% | 3,002,000 | 36,754,376 | 0 | 87.21% | .08966 | .00350 |

Of DIVA's 6,004 paid checks, 2,365 changed the credit decision. The other 3,639 incurred a cost and left the decision unchanged. At the 1% prior a check cannot reverse lending under either base finding. The always-buy policy still pays for one.

| Sensitivity scenario | Never buy | Always buy | Fixed confidence | Plain DIVA |
|---|---:|---:|---:|---:|
| Double the price to 1,000 | 26,896,892 | 29,756,376 | 26,505,048 | 33,752,376 |
| Weaker discrimination (55% versus 35%) | 26,896,892 | 16,789,404 | 20,770,716 | 18,787,404 |
| No discrimination (20% versus 20%) | 26,896,892 | 3,756,376 | 10,123,548 | 5,754,376 |

Sensitivity cells report realized net utility in base units. The stress tests preserve each policy's original calibration and re-use the same draws of risks and defaults. Never buying wins both sensor stress tests. DIVA’s zero base regret means the measured likelihoods selected the same decisions as the scenario oracle at these five priors. Outside supplier settlement, live calibration, and real loan outcomes require separate evidence.
