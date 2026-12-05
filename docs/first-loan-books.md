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
