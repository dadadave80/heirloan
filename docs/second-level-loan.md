# Second-level in-house repayment

The operating account of applicant.seed.heirloan.eth (0.0.11736454) sponsors a dedicated project-controlled borrower. Fixture derivation index 28 has EVM alias 0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46. Indices 0–27 belong to the separate conservation and scheduled-default demonstrations. Once Mirror confirms a native ID, the borrower can consent to `agent-<native account number>.applicant.seed.heirloan.eth`. The procedure signs the child consent in the Sepolia ENSIP-28 domain and stores it for the name owner. ENS registration and synchronized resolution need separate receipts.

## Read-only preflight

Run `bun scripts/second-level-loan.ts --inspect` to query the public Diamond and Mirror without loading a key. The initial rehearsal at Hedera block 43,943,660 observed 10,400 base units of sponsor headroom, a zero stage-3 edge, and an unactivated child alias. The existing sponsor had 2.23638770 HBAR, native USDC association and zero available USDC after its paid application. The live loan and ENS name still require funding, execution and publication.

| Role | Funding in test assets | Purpose |
|---|---:|---|
| Dedicated child | Single grant and its funding fee capped at 15.00000000 HBAR | 3 HBAR for the schedule reserve, plus measured fees for registration if required, reserve funding, approval, borrow and repay |
| Dedicated child | 0.000100 USDC | Interest subsidy from a recorded in-house grant |
| Sponsor | Up to 1.80000000 HBAR | Maximum fees for sponsorship and offering the terms |
| Seed | Existing vault liquidity | 0.001000 USDC principal, recovered on repayment |

The 15-HBAR ceiling also bounds the schedule reserve plus actual native funding, token-grant, association, sponsor and borrower fees across the stage. Every new transaction re-estimates its own gas against the remaining ceiling. Borrowing keeps a repayment allowance available. The individual upper bounds are never summed into a larger grant. The first live loan’s approval, draw and repayment receipts totaled 6.555400 HBAR. Native account activation fees charged to an external funding wallet are additional. The stage-4 expense allowance is reserved for its own fixtures. A read-only quote of 12.5 HBAR for the dedicated child returned a maximum funding fee of 1.69642228 HBAR (14.19642228 combined). This quote is illustrative and must be refreshed before disbursement.

## Coordinated execution

Set HEIRLOAN_FIXTURE_HOME to the project checkout containing the encrypted fixture root and applicant keystore. Run `bun scripts/fund-second-level.ts --quote 1250000000` to re-estimate that single activation grant without unlocking a signer. After the funding operator has approval for that amount, use `--execute-approved 1250000000` to journal and send exactly one transfer from hbar1 to index 28. The command validates its native receipt and refuses a fresh transfer to an existing child. A separately reconciled transfer can instead be supplied through HEIRLOAN_STAGE3_ACTIVATION_TX. Run the read-only preflight again after activation. If an automatic association slot is available, the authorized 100-base-unit USDC premium grant can establish the relation. Otherwise, `bun scripts/second-level-loan.ts --associate-funded` estimates and executes an explicit child association before that grant. The loan requires a confirmed token relation in either case. Pass the Mirror transaction ID of that grant in HEIRLOAN_STAGE3_PREMIUM_TX, then invoke `bun scripts/second-level-loan.ts --execute-funded` after the public paid application is complete.

The borrower funds its schedule reserve and approves exactly 1,100 base units before drawing. The return is immediate during the 7,200-second term. Signed transactions, expiry, ENS consent, sponsorship consent and operator outputs live in the gitignored .env-second-level directory. Preserve this directory through retries. Each step checks the signed chain, signer, target, value and calldata, and reuses the recorded signed transaction. If Mirror lags, repeat the same invocation after the receipt appears.

The paid-state checks require distinct beneficiaries. The second-level sponsor must receive a claim of 20 units, the seed treasury 40, and the borrower 40 earned units. The sponsor’s claim remains attributable to its own account. The evidence output includes the native USDC transfer children, both 3-HBAR reserve movements, fees paid by each signer, subsidy source, premium beneficiaries, schedule and five accounts' opening/closing USDC and HBAR cash balances. The cash window starts before the sponsorship transaction and ends on repayment. The subsidy and any preceding association or activation are separate from that cash window. Economic book lines include a seed subsidy only when the proven source is actually the seed. All participants are in-house and confirmed outside revenue stays zero.

Run `forge test --match-contract SecondLevelRepaymentTest` for the two-edge Diamond lifecycle with local native-system fixtures. Run `bun test scripts/second-level-loan.test.ts` for the native transfer, name, reserve and gas bounds.

The execution evidence distinguishes the borrower’s interest grant from operating-account income. The grant's actual native USDC sender must be the project seed, the existing applicant sponsor or the approved in-house funding account. For the HBAR grant, the native receipt must also show a debit to the approved stage-3 funding account. The 3-HBAR execution reserve remains with the individual loan payer when repayment closes the loan. Its subsequent native scheduled call and any terminal refund belong to a later period.

Once the registrar indexes the confirmed sponsorship edge, submit the four public ENS consent fields (name, account, expiresAt, signature) from `.env-second-level/loan/ens-input.json` to the configured registrar’s `POST /name-sync/consent`. Registration and resolution on Sepolia are separately verified.
