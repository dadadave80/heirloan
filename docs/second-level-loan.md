# Second-level in-house repayment

The operating account of applicant.seed.heirloan.eth (0.0.11736454) sponsors a dedicated project-controlled borrower. Fixture derivation index 28 has EVM alias 0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46. Indices 0–27 belong to the separate conservation and scheduled-default demonstrations. Once Mirror confirms a native ID, the borrower can consent to `agent-<native account number>.applicant.seed.heirloan.eth`. The procedure signs the child consent in the Sepolia ENSIP-28 domain and stores it for the name owner. ENS registration and synchronized resolution need separate receipts.

## Read-only preflight

Run `bun scripts/second-level-loan.ts --inspect` to query the public Diamond and Mirror without loading a key. The initial rehearsal at Hedera block 43,943,660 observed 10,400 base units of sponsor headroom, a zero stage-3 edge, and an unactivated child alias. The existing sponsor had 2.23638770 HBAR, native USDC association and zero available USDC after its paid application. The completed live loan is recorded below. ENS synchronization follows its own receipt sequence.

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

The paid-state checks require distinct beneficiaries. The second-level sponsor must receive a claim of 20 units, the seed treasury 40, and the borrower 40 earned units. The sponsor’s claim remains attributable to its own account. The evidence output includes the native USDC transfer children, both 3-HBAR reserve movements, fees paid by each signer, subsidy source, premium beneficiaries, schedule and five accounts' opening/closing USDC and HBAR cash balances. The cash window starts before the sponsorship transaction and ends on repayment. The subsidy and any preceding association or activation are separate from that cash window. The report keeps all donor subsidy lines in a separate pre-window book. It records sponsor, seed treasury and funding-account net USDC amounts by donor. Only an actual seed-funded subsidy reduces seed net income. All participants are in-house and confirmed outside revenue stays zero.

Run `forge test --match-contract SecondLevelRepaymentTest` for the two-edge Diamond lifecycle with local native-system fixtures. Run `bun test scripts/second-level-loan.test.ts` for the native transfer, name, reserve and gas bounds.

The execution evidence distinguishes the borrower’s interest grant from operating-account income. The grant's actual native USDC sender must be the project seed, the existing applicant sponsor or the approved in-house funding account. For the HBAR grant, the native receipt must also show a debit to the approved stage-3 funding account. The 3-HBAR execution reserve remains with the individual loan payer when repayment closes the loan. Its subsequent native scheduled call and any terminal refund belong to a later period.

Once the registrar indexes the confirmed sponsorship edge, submit the four public ENS consent fields (name, account, expiresAt, signature) from `.env-second-level/loan/ens-input.json` to the configured registrar’s `POST /name-sync/consent`. Registration and resolution on Sepolia are separately verified.

Before signing a grant, the funding command verifies the local encrypted fixture root, derives the expected child alias and checks hbar1's native account binding with Mirror. Before recording loan terms, the child's observed native balance must exactly equal its grant less any precisely journaled association fee. The script repeats that reconciliation before signing each fresh stage action.


## Verified Hedera testnet loan 2

The project-controlled borrower 0.0.11740754 drew 0.001000 test USDC and repaid 0.001100. Its parent 0.0.11736454 earned a withdrawable claim of 0.000020. The seed treasury earned a separate 0.000040 claim, and the borrower earned 0.000040 in additional borrowing capacity. The borrower had zero outstanding debt and zero remaining token allowance at close. Confirmed outside revenue was zero. [Borrower’s live history](https://heirloan.vercel.app/history/0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46?date=2026-12-05)

| Step | Native consensus receipt | Gas used | Fee (test HBAR) |
|---|---|---:|---:|
| sponsor | [1796451029.279585104](https://hashscan.io/testnet/transaction/1796451029.279585104) | 233,507 | 0.44366330 |
| offer | [1796451045.119400667](https://hashscan.io/testnet/transaction/1796451045.119400667) | 307,180 | 0.58364200 |
| reserve | [1796451059.879376104](https://hashscan.io/testnet/transaction/1796451059.879376104) | 57,324 | 0.10891560 |
| approve | [1796451075.017392126](https://hashscan.io/testnet/transaction/1796451075.017392126) | 727,008 | 1.38131520 |
| borrow | [1796451546.028996025](https://hashscan.io/testnet/transaction/1796451546.028996025) | 2,353,929 | 4.47246510 |
| repay | [1796451556.709506863](https://hashscan.io/testnet/transaction/1796451556.709506863) | 150,251 | 0.28547690 |

The five-account cash window spans blocks 43,951,197–43,951,456. The vault’s USDC balance rose from 991,000 to 991,100 base units. The sponsor and treasury had accrued claims at close, with no cash withdrawal in this period. The borrower finished with 1.87150000 test HBAR and zero test USDC. Schedule payer 0.0.11740908 held the three test HBAR reserved for loan 2’s scheduled callback. [Native schedule](https://hashscan.io/testnet/schedule/0.0.11740909)

Before the cash window, hbar1 paid the borrower 12.50000000 test HBAR and 0.000100 test USDC. The funding account’s gas for both transfers was 1.22495280 test HBAR, making its native debit 13.72495280 test HBAR. The borrower paid 1.38032720 test HBAR for explicit USDC association. The whole stage consumed 9.88075810 test HBAR in native fees and held 3.00000000 in the schedule payer at loan close. HCS publishing fees belong to a separate period. [Activation](https://hashscan.io/testnet/transaction/1796450708.997400104) · [Association](https://hashscan.io/testnet/transaction/1796450925.479010104) · [Premium grant](https://hashscan.io/testnet/transaction/1796450996.039107104)

The public evidence includes five opening and five closing balances, the verified schedule, 13 loan-window book entries, the separately funded interest grant and the terminal outcome. To verify the entire publication batch against native receipts and the actual public books reader without signing, run `bun scripts/publish-second-level-books.ts --verify`. [Evidence](../agent/data/second-level-loan.json)

HCS topic 0.0.11737491 sequences 36–54 hold the complete 19-record set. Publication cost the seed 0.14750182 test HBAR across these receipts. The public reader replayed every record after submission. [First funding entry](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/36) · [Loan outcome](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/54) · [Public books](https://heirloan.vercel.app/books)

## Scheduled callback after repayment

Loan 2 was repaid at consensus timestamp `1796451556.709506863`. Native schedule `0.0.11740909` later called `finalize(2)` on product `0.0.11737004` at `1796458752.068879307`, in block 43,954,968. The scheduled transaction succeeded and used 31,620 of its 600,000 gas limit. The full on-chain loan tuple was identical immediately before and after that block, with status `Repaid`. The callback emitted zero product events, and its native record contained zero token transfers. [Repayment](https://hashscan.io/testnet/transaction/1796451556.709506863) · [Native schedule](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11740909) · [Scheduled execution and fee](https://testnet.mirrornode.hedera.com/api/v1/transactions?timestamp=1796458752.068879307)

The dedicated payer `0.0.11740908` held 3.00000000 test HBAR before execution and paid 0.05976180 in network fees. Its remaining 2.94023820 test HBAR matched both the closing balance and the balance checked at block 43,955,004. This fee falls after the published origination and repayment accounting window. The original reserve funder was the borrower, `0.0.11740754`, as verified from the funding receipt, the offer and the payer’s immutable `funder()`. [Funding receipt](https://hashscan.io/testnet/transaction/1796451059.879376104) · [Callback result](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11737004/results/1796458752.068879307) · [Payer](https://hashscan.io/testnet/contract/0.0.11740908)

At that check the payer’s `released()` flag was false. Recovery requires two additional signed transactions. A product administrator must attest the terminal native receipt with `confirmTerminalReceipt(2, digest)`, and the original borrower must call `withdrawRefund(receiver)` on its payer. The digest of the full 48-byte native transaction hash is `0x934c062cef764031e0291366b0ea2dff576d97db1f375912c516ee89d84cb6de`. [Admin confirmation](../src/loans/Loans.sol) · [Funder withdrawal](../src/loans/LoanPayer.sol)
