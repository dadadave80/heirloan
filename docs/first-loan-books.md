# First in-house loan books

At the close of loan 1, the seed and treasury had earned a combined claim of 0.000600 test USDC. The seed supplied its in-house borrower with 0.001000 test USDC to pay interest. Including that subsidy, the underwriter's net USDC income was **−0.000400**. The borrower earned 0.000400 of credit backed by vault cash. Outside revenue and independent customers both totaled zero. The loan used no paid inference or vendor input. Network expenses for this period were **9.66002200 test HBAR**, including setup actions and repayment. These books keep each asset in its native units.

| Movement | Test USDC |
|---|---:|
| Seed capital into vault | 0.990000 |
| Principal disbursed, then recovered | 0.010000 |
| Gross interest paid by borrower | 0.001000 |
| Sponsor premium earned | 0.000200 |
| Protocol premium retained for treasury | 0.000400 |
| Protocol premium backing earned borrower credit | 0.000400 |
| Vault cash at close | 0.991000 |

The deposit supplied capital. The draw exchanged cash for a loan receivable, which repayment extinguished. The sponsor and treasury claims remained in the vault. The reserve changed custody twice and ended with the dedicated payer holding 3 HBAR. Both borrowers' gas top-ups, both reserve movements, and interest prefunding stayed inside the project. Consolidated cash across the four accounts remained 1.000000 USDC; network charges reduced their aggregate HBAR balance. There is no USDC/HBAR conversion or combined-currency profit estimate.

## Period and independent verification

The opening Mirror balance snapshot was 1796430509.104108104 and the closing snapshot was 1796432312.068665594. The 15 consensus records within this interval comprise eleven parent transactions and four USDC child transfers. The journal splits the repayment into recovered principal, the two premium claims and earned credit. It attributes each native transaction fee to the account debited. Schedule execution or HCS publication after the closing snapshot belongs to a later period.

| Account | Opening USDC | Closing USDC | Opening HBAR | Closing HBAR |
|---|---:|---:|---:|---:|
| Seed 0.0.11736783 | 1.000000 | 0.009000 | 18.54596000 | 6.32007726 |
| Borrower 0.0.11736454 | 0 | 0 | 2.67052696 | 2.23638770 |
| Vault 0.0.11737004 | 0 | 0.991000 | 0 | 0 |
| Schedule payer 0.0.11737219 | 0 | 0 | 0 | 3.00000000 |

Run `bun scripts/first-loan-books.ts` to print all 22 HCS-ready book records and replay balances offline. Add `--verify-mirror` to fetch the two independent balance snapshots and all per-account transactions in the fixed period. The schedule payer was created during draw and returns HTTP 404 at the opening snapshot. The verifier deduplicates consensus timestamps across accounts, compares each native fee, compares cash and token movements per account at each timestamp, and checks the recorded beginning and ending balances. [Repayment transaction](https://hashscan.io/testnet/transaction/1796431524.412570747) · [Vault historical balances](https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11737004?transactions=false&timestamp=lte:1796432312.068665594)

## Journal format

Every line is a version-1 book envelope identified by chain 296, consensus timestamp and event kind. Its body contains the asset, integer amount, native accounts, counterparty classification, transaction ID and consensus timestamp. Loan and application identifiers link related lines. Each line fits one HCS message. A confirmed HCS topic and sequence number can identify a published envelope independently of its underlying Mirror settlement. The offline generator produces envelopes without submitting them.

Use applicationPaymentBook or riskPaymentBook only after confirming the exact native settlement. Amounts are in USDC base units. The caller establishes whether a counterparty is in-house, independently verified, or unverified. A distinct address alone cannot prove outside-team participation. Replay counts each receipt once, rejects conflicting duplicates, and credits outside revenue only to independently classified application payments. The in-house risk service appears as spending in the underwriting agent's own books. When consolidating project accounts, the corresponding seller receipt is an internal transfer.

## HCS publication expenses

The 22 historical lines were published on topic 0.0.11737491 at sequences 2–23. Those submissions cost 0.16052469 test HBAR in total. Sequence 1 records the original loan outcome and its submission cost 0.00743684 test HBAR. Creating the journal topic cost a further 0.68069913 test HBAR. These are journal setup and publication expenses incurred after the first-loan accounting window; they are excluded from its 9.66002200 test HBAR of network fees. [Journal topic](https://hashscan.io/testnet/topic/0.0.11737491) · [Outcome message](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/1) · [First book message](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/2) · [Final historical book message](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/23)


The historical HCS envelopes group setup, funding and loan movements under loan 1. Capital, gas top-ups and reserve transfers belong to the demonstration period. Only the two premium claims and actual principal losses enter loan-claim income. Each included movement is pinned to its original native transaction and consensus timestamp. An additional unrelated transaction touching these accounts would make the fixed-period verifier report a mismatch; it does not auto-assign it to this loan.

The named operating account is 0.0.11736783 and the product vault is 0.0.11737004. The underwriter figure adds premium claims attributable to that account and every application fee it actually received, then subtracts its own verified risk payments, loan-interest subsidies, application-fee subsidies and attributed loan losses. This is a single-account result. Confirmed outside revenue sums only verified independent application fees and independent borrowers’ premium claims attributable to the seed. The journal reports in-house and unverified application receipts separately. Each named counterparty has one affiliation in the replay. Cash belongs to its recorded holder; earned borrower credit remains a liability. The four project-controlled accounts were established before this demonstration. Each native fee was charged to one of them.

Future native records can identify a child nonce and an explicit settlement leg. Each transaction/nonce maps to one consensus timestamp. A leg belongs to a unique movement; repeating its index cannot add another payment. Child records sharing their parent transaction ID keep their distinct timestamp and nonce. The original 22 HCS envelopes remain byte-for-byte intact and use the archived Mirror nonces. A write-off requires an outstanding draw for the same loan, borrower and vault. Subsequent premium claims require a named beneficiary. Public replay verifies new financial movements against the underlying native receipt and requires a matching product default event for a posted write-off.
