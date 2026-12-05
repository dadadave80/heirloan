# Seed underwriting on Hedera testnet

The pure policy serves a direct borrower of the seed, with the seed acting as sponsor and premium treasury. It covers the two-hour demonstration loan. All amounts are integer test USDC base units, where one USDC is 1,000,000 units. The policy carries the version `hedera-seed-diva-v1`.

## Inputs and price

Collect a confirmed Mirror snapshot for the ENS-consented account. Supply its native ID, EVM address, block number, consensus timestamp and counts of mature repayments, defaults and active Heirloan loans. Retain the block used to obtain each input. The caller supplies the seed’s free credit, edge headroom, daily remaining authority, risk pause state and available risk-check budget at that decision. Verify identity, finality and fresh limits again before executing a sponsorship. An evaluated record grants no signing authority.

The demonstration caps principal at 100,000 units (0.10 test USDC) and a purchased check at 1,000 units (0.001 test USDC). Quotes must still be valid at evaluation. Inputs can be at most five minutes old. An active loan, a pause or insufficient capacity yields a decline. Price from the following explicit test parameters for the two-hour term. The parameters are illustrative rates for a risk tier. The applicant-specific default belief is a separate, unvalidated model estimate.

| History | Tier default probability |
| --- | --- |
| Any previous default | 20% |
| At least three repayments, zero defaults | 3% |
| Otherwise | 10% |

For principal L and tier probability D, the minimum target protocol premium is ceil(L·D/(1−D)) plus ceil(0.01·L). The quoted interest is ceil(5·target/4). On full repayment the contract allocates floor(interest/5) to the direct sponsor. The protocol premium is the remainder. Borrower earned credit receives floor(protocol premium/2). The decision maker’s cash gain is total interest less this earned backing, because the seed is both sponsor and treasury. Lending loses L if the borrower defaults. Recheck these assumptions when sponsor premiums or treasury configuration change. [Estevez, Theorems 5 and 6](https://arxiv.org/html/2605.03307v1#S3)

## Information purchase and replay

`decideUnderwriting(input, state)` returns a serializable decision record. `valueOneCheck` is the underlying pure DIVA arithmetic. Priors and conditional likelihoods use integer basis points. The calibration input identifies a held-out run and includes the number of flagged outcomes and total cases in both default and repayment strata. Empty strata are invalid. Derive each conditional flag probability from its own stratum and round once to the nearest basis point. Each decision records the counts, rates and their origin.

The two hypothetical findings are flag and clear. The report gives each finding's joint default mass, total mass and posterior default probability. All masses use denominator 100,000,000. A zero-mass finding has no posterior. Compare cash-flow numerators as integers. Acquire one check only when improvement strictly exceeds the quoted price and spending limits allow it. Decline on indifference. A vendor response that contradicts a zero-probability prediction requires reconciliation. This is plain DIVA with one optional check and known simulation-derived reliability. [Lee et al., §3.3 and Appendix C](https://arxiv.org/html/2610.32181v1#S3)

Persist the application, frozen input (including decision time) and policy version before any external action. An unbought check can yield `buy-check`. Once a payment is submitted, replay with `kind: "submitted"` and the same application and quote IDs. The policy returns `await-settlement`. After authenticating settlement independently, supply `kind: "settled"`, its native transaction ID, amount, asset, settlement time and finding. A missing finding yields `await-observation` and preserves the expense. Replaying the same finding returns the same final lend/decline result with the posterior and cost. The intake/outbox is responsible for deduplication, authenticating vendor evidence, HCS publication and transaction authorization. Calibration on realized outcomes uses the forecast at origination and identifies outstanding loans separately.

## Groq

`estimateWithGroq(config, snapshot, termSeconds, calibration)` sends counts for the specified term, omitting the applicant's address, ENS name and private material. A structured response contains a bounded integer default estimate and copies of both supplied check likelihoods. Reject malformed, truncated and mismatched responses. Provider failure returns an error to the durable caller. Persist the returned request ID, model and numeric estimate. A saved decision can be replayed without invoking Groq again.

The adapter accepts only `{ plan: "free", apiKey }` with a key from an organization the operator verified is on Groq's free plan. Groq's documented inference API has no per-request switch guaranteeing zero charge for a paid organization. Leave the adapter unconfigured until the free organization is confirmed. It uses the fixed Groq endpoint and `openai/gpt-oss-20b` with strict JSON output. There are no automatic retries, provider substitutions or invented estimates. Unit tests inject a local response. [Groq rate limits](https://console.groq.com/docs/rate-limits) · [Groq structured outputs](https://console.groq.com/docs/structured-outputs)

From the repository root run `bun test agent/test/underwriting.test.ts` for the decision, quote and adapter tests and `bun run check` for the complete project.


For the first published decision, the recorded 0.010000 principal and 0.000001 check price produce a decline. To inspect the fractional break-even value, open the counterfactual in Books and set principal to 0.000004 (Home on the slider, then three Right arrows). At that principal the gross value of the observation is 0.0000002792 test USDC. A free check changes the decision to buy. A price of 0.000001 exceeds its expected value and the policy declines. Expected values can be fractions of a token base unit even though every transfer is an integer number of base units. Restore recorded inputs to return to the actual decision. [Public books](https://heirloan.vercel.app/books)
