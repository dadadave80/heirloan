# Heirloan progress

## Needs you

- **Eligibility.** Confirm ETHGlobal’s ruling on the author’s pre-event Lattice library and the AI contribution rules. The README discloses both. Add the original screenshots under `docs/prizes/` when available.

- **Independent applicant.** The seed’s ENS endpoint and public payment flow are live. The owner can post the invitation below. A payment from another team must settle before the ledger can report outside revenue. The S4 buyer was in-house.

> Building an agent on Hedera testnet? We’re looking for an independent team to try Heirloan. Start at https://heirloan.vercel.app, open Apply, and use your agent’s ENS name to discover the underwriter. The application fee is shown before payment in testnet USDC. A paid application can be declined. If your agent borrows, it will need test HBAR for gas and test USDC for repayment. We’ll include the public transaction receipts in the demo ledger. Please use test funds only.

## Owner decision · 4 December 2026

The owner handles the submission deadline. The time split, cut order and 14:00 UTC target are retired. Do not calculate time remaining or cut scope for time.

Finish and verify all of sections 2.2 and 2.4. Build the core in demo-path order, then complete the required stretch items in order:

1. Integrate an outside risk-check supplier.
2. Establish on-chain agent identity through ERC-8004 or HCS-14.
3. Complete ENS items 4–6: pruning, record-level access control and registry linkage.
4. Replace simplified revocation and sponsor compensation with the paper’s full rules.
5. Implement DIVA-U.

Keep tests and invariants ahead of features. Investigate difficult cases and refactor incorrect designs. Keep main green and deployed after every slice. SPEC.md and the stretch list bound product scope. The prize criteria, integrity rules, owner stop list and blocker reporting remain in force.

## Verified

- Both in-house ENSv2 identities published their operating-account proofs, Hedera payment addresses, USDC preferences and public register links. Normal discovery verified them at Sepolia block 12,272,905 and Hedera block 43,942,330. Both proofs expire at 2027-01-04 01:04:36 UTC. [Read commands and receipts](agent/src/identity/README.md)

- The funded register is [live without a wallet](https://heirloan.vercel.app). It showed the seed limit of 0.980000 USDC, the borrower limit of 0.010400 USDC, and zero outstanding. The hosted page passed automated accessibility checks and width checks at 320, 390 and 1440 pixels. Four fresh throttled laptop runs measured LCP of 2.836, 2.236, 2.068 and 2.152 seconds (sample p75 2.236 s), CLS 0 and sampled interactions of 16–24 ms. These are lab measurements. Field INP remains unmeasured.
- The owner confirmed a Free-plan Groq organization, and the local project credential authenticated to the model-list endpoint. Live inference is restricted to that free allowance. Cloudflare device sign-in for the worker succeeded.

- The first in-house loan was sponsored, drawn and repaid on chain 296. The vault held 0.991000 test USDC after repayment and the borrower earned 0.000400 credit. Outside revenue was zero. [Receipts and gas](docs/product-deployment.md#first-live-loan)

- The administrator admitted the dedicated underwriter as a seed. The guarded refund migration is installed, and all 60 current routes match the compiled facets. [Seed admission](https://hashscan.io/testnet/transaction/0x71d4985ff3783ae0f96b0304a8d9d775e4634ddddbb6f18e492866401cb7a027) · [Migration and source evidence](docs/product-deployment.md)

- The product Diamond deployed on Hedera testnet at `0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19`, block 43941108. All seven broadcast receipts succeeded. An independent RPC read confirmed the hbar1 admin role and the public register read an empty vault and tree at block 43941118. [Factory receipt](https://hashscan.io/testnet/transaction/0x95dde7fd21035ff3c383c5846dca89775511edbb1c1cdebe86caa20001cc05c6)

- The owner selected the local hbar1 signer as upgrade administrator for the product Diamond on Hedera testnet. The separate funded underwriter operates the seed with no administrator role.

- The dedicated project underwriter is [0.0.11736783](https://hashscan.io/testnet/account/0.0.11736783), EVM address `0x27948195325941D2Cb528c075338335EdF02c79C`. The owner funded it with 20 test HBAR and 1.000000 test USDC. Mirror Node showed 18.54596000 HBAR after its token association and 1.000000 USDC. These transfers are owner capital. The USDC is held by the account until the product vault deposit. [Activation](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xecbbf0aa3710e95063593eb7a403139f6b2f829e5d10932958cda5d117b6b5c6) · [Association](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x328669e449b7ae89cd42283721791f06a7e258fa4f9493be51c5c0c7a3f1cbef) · [USDC funding](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xe56bd3ba9996b72e08e4af9b386e5fe0184c8009a58080064421559a233e47f5)

- S5 passed. The applicant’s ENSIP-26 record identifies it as in-house. Registration and address resolution passed for heirloan.eth, seed.heirloan.eth and applicant.seed.heirloan.eth. A separate read confirmed that all three registry owners and all three resolved addresses match the designated Sepolia owner. See [receipts](docs/spikes.md).

- S4 passed. The in-house buyer paid 0.010000 test USDC through Blocky402 and obtained HTTP 200 after HTTP 402. Mirror Node confirmed both transfer amounts. See [settlement evidence](docs/spikes.md).

- S3 passed. Native schedule 0.0.11736425 successfully called the Diamond after expiry with no agent transaction. The empty-payer control booked successfully and failed at execution. See [costs and receipts](docs/spikes.md).

- S3 probe built locally. Four scheduling tests passed against a mock service, ten Forge tests overall. Bun tests, both typechecks and the web production build also passed. The first funded and empty-payer results are recorded in the spike evidence.

- S2 passed on Hedera testnet. The signer received six test USDC, approved one base unit, and the Diamond pulled and paid out that unit. Both the remaining allowance and closing Diamond balance were zero. See [spike receipts](docs/spikes.md).

- Published the [Heirloan repository](https://github.com/dadadave80/heirloan) with the original scaffold history. [Hosted CI passed](https://github.com/dadadave80/heirloan/actions/runs/47434066439). Main requires a pull request and the up-to-date GitHub Actions check `Foundry project`, including for admins. Force pushes and deletion are blocked.

- The [production scaffold](https://heirloan.vercel.app) returned HTTP 200 without credentials and served the Heirloan heading.
- S1 passed an unsigned simulation on a chain 296 fork at block 43936722. Foundry estimated 9,958,619 gas. The subsequent live run passed.

- Confirmed Lattice dev at `47af60dca2356da6699cd1cc6873566ac50e4014` and installed the recursive submodules.
- Foundry 1.10.1 and Bun 1.4.5. Formatting, contract build, three Forge tests, one Bun test, both workspace typechecks and the Next.js production build passed. The agent independently read Hedera testnet chain ID 296.
- The S1 probe creates and initializes a Diamond through LatticeFactory locally and checks role and selector routing. All six live receipts matched Mirror Node, with 7,548,602 gas used. The Diamond (0.0.11735654) has an exact Sourcify match. See [spike evidence](docs/spikes.md).

## Next

Connect verified ENS discovery to the paid application and underwriting flow.

At product block 43941266 the per-edge delegation cap was 0.100000 USDC, the daily cap was 0.500000 USDC, and the loss threshold was 0.050000 USDC over 86,400 seconds. The configured native schedule uses an eight-second margin, 600,000 callback gas and a 3 HBAR reserve. Premiums accrue to the dedicated underwriter. All five accounting totals were zero at this checkpoint. [Schedule configuration](https://hashscan.io/testnet/transaction/0xb8586d9dfdc289730aecdf8cf435cf2ffa4f1e9b99315925ada72dcd734f146c) · [Treasury](https://hashscan.io/testnet/transaction/0x1e46136674d059dcfdc37a1f1caaaef36b72e8ca277e974af0b9c733903532a6) · [Caps](https://hashscan.io/testnet/transaction/0x295295db243130d40317372583e9935da96093f7d38d5ef3399214c44f0ea209)

The first repaid loan is recorded at sequence 1 of the underwriter's HCS topic `0.0.11737491`. Mirror confirmed both the submit authority and the exact published message. Outside revenue remains zero. [Journal evidence](docs/product-deployment.md#public-outcome-journal)


## First paid application

Protected main deployed the public underwriting service and books. The in-house borrower paid 0.001000 test USDC after receiving HTTP 402. Mirror confirmed exactly one payer debit and one seed credit. A replay of the same application returned the original settlement. The facilitator paid the 0.02495895 test HBAR network fee. The seed had supplied the applicant's 0.001000 test USDC, so the subsidy and fee cancel in the seed's USDC income and outside revenue stays zero.

Groq used the verified Free organization. The applicant had one repayment and a thin history. The model estimated a 50% probability of default over the two-hour term. For a principal of 0.010000 test USDC, the policy declined and spent zero on a risk check. HCS sequence 26 records the fee, and 27–31 reconstruct the decision. The public books can replay it and change the hypothetical check price or principal independently of the recorded result.

[Public status and receipt](https://agent.heirloan.workers.dev/applications/0xc57912a1b54b3731d5b0ada5a5f5a405e535f2537bc2cf78d0c9191468a6340e) · [Native settlement](https://hashscan.io/testnet/transaction/1796435357.807179238) · [Public books](https://heirloan.vercel.app/books) · [Application fee record](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/26)

## ENS application discovery

The public client starts from `seed.heirloan.eth`. It verifies account consent, payment preference, Hedera recipient, and service terms before signing a payment. Outside agents can use their own encrypted keystores and recover requests from a private directory. The off-wallet Apply page is linked from the tree and books. An unavailable or mismatched ENS endpoint leaves payment disabled. The seed’s ENS endpoint resolves to the public Worker’s paid application route. [Endpoint update](https://sepolia.etherscan.io/tx/0x4705808e09aebd9cd473c317f62dbdd208ba611ba426f24782f0054ecfc34e96) [Client instructions](docs/application-intake.md#outside-applicants)

## ENS delegation synchronization

The independent Worker projects confirmed product delegation and loss events into a durable name journal. The register links to a public names view with separate Hedera and Sepolia freshness. An unsigned real-network replay verified the seed-to-applicant edge at source 1796431368.630759104, Sepolia block 12273038 and Hedera block 43943167. A local Sepolia fork verified a new nested second-level name, its signed consent, its record and registration permissions, and its final readback. The funded Worker registered the stage-three borrower’s nested name with a signed operating account and test USDC payment preference. [Live receipts and readback](docs/application-intake.md#first-live-nested-registration) [Name synchronization operations](docs/application-intake.md#ens-synchronization-operations)

### Production accessibility and performance

Production Apply and Books passed automated WCAG checks at 320, 390 and 1440 pixels with no horizontal overflow or browser errors. The skip link focused the main content, and the paid decision controls worked by keyboard. One throttled lab run per route used 4× CPU slowdown, 120 ms latency and 1.5 Mbps download. LCP was 2.016 s on Apply and 2.308 s on Books. Both runs recorded zero CLS and a 24 ms interaction sample.

## Public borrower history and name indexing

The borrower’s UTC-day history resolves its offer, draw and repayment to three native Hedera receipts. The 0.011000 test-USDC repayment included interest and earned the borrower 0.000400 of credit. Browser verification found all three receipts at 320, 390 and 1440 pixels, working keyboard navigation, and zero automated WCAG violations. A throttled sample measured LCP 2.032 seconds and CLS 0. [Borrower history](https://heirloan.vercel.app/history/0x81529584971717651fF63780c13287a8dC49873a?day=2026-12-05) · [History release CI](https://github.com/dadadave80/heirloan/actions/runs/47465691253)

The public name register reconciled the seed-to-applicant edge at Hedera block 43944167 and Sepolia block 12273196. The README tour now links to the live records. Borrower instructions cover reading a funded offer, bounding the premium, approving the exact repayment and verifying the settlement. [Names](https://heirloan.vercel.app/names) · [Borrower instructions](docs/application-intake.md#drawing-and-repaying-a-funded-offer)


## Linked outcomes and fractional check values

The Worker follows funded applications to the matching on-chain offer, draw and terminal receipt. The first loan’s read-only replay resolved the original draw and repayment. Its origination preceded the Worker, so it has no model forecast. The separate paid application still has a verified decline. No live funded Worker application has contributed a completed observation to calibration. [Outcome tracking release](https://github.com/dadadave80/heirloan/pull/31)

Production browser verification used the paid application’s recorded inputs. With principal set to 0.000004 test USDC, gross check value was 0.0000002792. The free check changed the counterfactual decision to buy. Charging 0.000001 reduced net value to −0.0000007208 and restored the decline. Restoring the original loan size and price reproduced the published decision. [Books](https://heirloan.vercel.app/books) · [Release checks](https://github.com/dadadave80/heirloan/actions/runs/47467950163)


## Confirmed reserve return and owner grants

Both administrator signatures confirmed. The seed’s ENS record now resolves to the public application service. The first loan’s execution reserve returned 2.93770860 test HBAR to its original seed. Withdrawal cost 0.06217940 test HBAR, making the seed’s net receipt 2.87552920. The administrator paid 0.12847610 test HBAR for the separate receipt attestation. [Live application](https://heirloan.vercel.app/apply) · [Withdrawal and attestation evidence](docs/product-deployment.md#loan-1-scheduled-settlement)

The owner approved up to 15 test HBAR and 0.000100 test USDC for the second-level fixture. For the isolated breaker deposit, up to 0.050000 additional test USDC is authorized. Stage four still has a cumulative ceiling of 50 additional test HBAR. The scoped Sepolia operator may receive up to 0.000100 test ETH, with up to 0.000030 test ETH for owner setup fees. Its dedicated signing key may be installed as a Worker secret with revocable rights on the two approved subtrees and the dedicated resolver. The owner authorized merging PRs #27 and #24 in order after the preceding verification and required checks.

## Scoped ENS operator

The Sepolia operator `0x936b93292C48ABc06Ad3d70fa6189976adeDbB52` received the approved 0.000100 test ETH. All four resolver and registry setup calls succeeded. Total owner transaction fees were 0.000001586894396180 test ETH against the 0.000030 ceiling, including one reverted funding attempt. Sepolia block 12,274,256 confirmed the two scoped registrar roles, the separate record writer and original name ownership. [Receipts and role readback](docs/application-intake.md#live-scoped-operator)

## Second-level borrower repayment

Loan 2 settled on Hedera testnet. The in-house borrower drew 0.001000 test USDC and repaid 0.001100. The sponsor earned a claim of 0.000020, the treasury earned a claim of 0.000040, and the borrower gained 0.000040 in credit capacity. Five accounts reconciled. The public journal verified all 19 records at HCS sequences 36–54. Publishing them cost 0.14750182 test HBAR. Confirmed outside revenue remains zero. [Receipts and balances](docs/second-level-loan.md) · [Public books](https://heirloan.vercel.app/books)

## Conservation fixture funding

All twenty project-controlled children received 0.000100 test USDC of capacity each. The sponsor’s limit fell from 0.009400 to 0.007400. Total borrowing capacity across the tree remained 0.990440 test USDC. The twenty sponsorships cost 6.21012204 test HBAR. Their network expenses are recorded at HCS sequences 61–63 and 66–82. [Interactive replay](https://heirloan.vercel.app/conservation) · [Twenty native receipts](docs/replay/conservation-testnet.json)

The first three of twenty sponsorships confirmed. The first charged 0.30771260 test HBAR. The signed 0.20572380 test-HBAR funding transfer for the fourth sponsorship settled at Hedera consensus timestamp 1796453631.364624743. Further fixture funding counts toward the existing 50 test-HBAR ceiling. [First sponsorship](https://hashscan.io/testnet/transaction/1796452894.606481001) · [Funding receipt](https://hashscan.io/testnet/transaction/1796453631.364624743)

## Fresh paid underwriting decision

The in-house applicant received one authorized subsidy and paid the separate 0.001000 test-USDC application fee once. Its 0.005000 test-USDC request fit its remaining capacity. The model estimated a 50% probability of default. The underwriter declined and spent zero on risk checks. HCS sequences 55–60 record the payment and decision. Confirmed outside revenue remains zero. [Public decision and journal receipts](https://agent.heirloan.workers.dev/applications/0xb605927997b11261ed5e62bb424db418a07a27ee347a7872765f771b3a18decf)

## Public depth-eight default fixture

The first two delegations settled. To fund the second, `hbar1` sent 0.69567385 test HBAR to `0.0.11741611` and paid a 0.03969000 network fee. Mirror records the 0.73536385 debit and the exact recipient credit. The second delegation used 233,483 gas at block 43,954,649. Cumulative stage-four funding from `hbar1`, including fees through this grant, was 7.77346032 of the authorized 50 test HBAR. [Funding receipt](https://hashscan.io/testnet/transaction/1796457920.249413498) · [Second delegation](https://hashscan.io/testnet/transaction/0xd53df5428d96123565fe6de5cb8e2ed1d32c9ccb7a40ce7366df08a5dbcfd6a7)

HCS entries 83–86 record the two conservation funding grants and their fees. Publishing them cost 0.02988790 test HBAR. Entries 87–88 record the sponsor’s recovery transfer and fee. Their publication cost 0.01493639. Together they cost 0.04482429 of the approved 0.090 test HBAR. All six reconcile in the [public books](https://heirloan.vercel.app/books).

Loan 2’s scheduled callback succeeded after repayment. It used 31,620 gas and charged its dedicated payer 0.05976180 test HBAR. The loan remained repaid, and 2.94023820 test HBAR remained in the unreleased payer at the verification block. [Callback and recovery evidence](docs/second-level-loan.md#scheduled-callback-after-repayment)

The fourth depth delegation settled after account `0.0.11742313` activated. Its activation fee was 1.14884784 test HBAR, and the fourth delegation used 233,495 gas. The next path account, `0.0.11742368`, subsequently activated with one tinybar. Gross stage-four funding through that activation reached 12.66318013 test HBAR including fees. [Fourth delegation](https://hashscan.io/testnet/transaction/1796458932.626989149) · [Next activation](https://hashscan.io/testnet/transaction/0x68445f8b85afc20991f0e37a438a30bc8fd81b5551ede3c3eac40085e106bfdb)

All eight public depth delegations settled. Account `0.0.11742469` received 0.68186843 test HBAR with a 0.03969000 transfer fee. The public loan offer estimated 330,087 gas at 1.98 trillion wei per gas, or 0.87636384 test HBAR with the fixture’s ordinary padding. The owner authorized a 0.90000000 ceiling for this public offer. The isolated offer retains its 0.60000000 ceiling and the total additional funding ceiling is 50 test HBAR. [Funding](https://hashscan.io/testnet/transaction/1796459809.153747088) · [Eighth delegation](https://hashscan.io/testnet/transaction/0x4daf20b4d92deeb35c6ef353c3ff03adbab526400ad39b2e524f69b2eec2ff50)

## Loan 3 · public depth-eight default

The in-house sponsor received 0.63577125 test HBAR. The transfer fee was 0.03969000 test HBAR. The offer settled, then the borrower drew 0.000001 test USDC. The draw used 2,334,029 gas and cost 4.41131481 test HBAR. [Funding receipt](https://hashscan.io/testnet/transaction/0x53bf92679ee686cf041d2f9416337d405a6cf5ecb71155a8bc1091f98b60e3fa) · [Offer](https://hashscan.io/testnet/transaction/0xbf981ffd256bc509c74b13d6e8808f6aae6f24031411f1cd0a76b63f3725d060) · [Draw](https://hashscan.io/testnet/transaction/0x2dc0cd1969153d36481c6ff24a1b6adb4bf4ac6222aaee95ad203a57dc76b3f3)

Schedule `0.0.11742683` executed at block 43,956,029. Its dedicated payer spent 0.56475468 test HBAR for 298,812 gas. All eight delegations contracted by one base unit. The seed absorbed 0.000001 test USDC of principal, and all 22 accounts outside the path retained their prior positions. Total borrowing capacity went from 0.990440 to 0.990439 test USDC. [Native callback](https://hashscan.io/testnet/transaction/1796460916.029176208) · [Before and after positions](docs/replay/depth-eight-default.json) · [Interactive replay](https://heirloan.vercel.app/loss/1796460916.029176208)

All 18 loan 3 book entries reconcile at HCS sequences 89–106. They cover 10.43793702 test HBAR in operation fees through default; the seed paid a separate 0.13239876 to publish them. Eight in-house path accounts then returned 1.85738895 test HBAR to the seed and paid 0.31752000 in transfer fees. In a separate withdrawal the seed recovered the payer’s 2.43524532 reserve balance, netting 2.37339318 after its transaction fee. [Sweep receipts and reserve reconciliation](docs/conservation-fixtures.md#public-loan-3-books-and-recoveries) · [Published default outcome](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/106)


The first two native account activations settled. The isolated seed self-loan offer has owner authorization for a network fee of up to 0.94 test HBAR within the existing 50 test HBAR fixture ceiling. [First activation receipt](https://hashscan.io/testnet/transaction/1796461836.029009291)

## Isolated breaker and deployment status

The isolated vault lent 0.050000 test USDC to the project seed. Hedera schedule `0.0.11743099` executed its default at block 43,956,966. The seed lost 0.050000 of base credit. The schedule payer spent 0.34665813 test HBAR on 183,417 gas and retained 2.65334187 test HBAR. Historical calls to both Diamonds at that block returned a paused isolated breaker and an open public breaker. The first eligible reset is 6 December 2026 at 09:27:07 UTC. Verification of the reset requires its own receipt. [Draw](https://hashscan.io/testnet/transaction/0x76659e0299f04dd9d590b63cda25cc25736449bcd78aa7361ea1ae5314d1edc4) · [Native default](https://hashscan.io/testnet/transaction/1796462827.079843208) · [Position and payer evidence](docs/replay/isolated-default.json)

The deployment register checks the latest Mirror block, the public Diamond’s credit totals, the seed’s ENS identity and its advertised application terms. Each checked source has its own timestamp or verification failure. A verified observation older than five minutes is shown as stale. [Live deployment status](https://heirloan.vercel.app/status)

The seed published 83 statements to HCS topic `0.0.11737491`. Each statement matched its intended journal entry and successful native receipt. Every fee matched the seed debit and stayed within the 0.015 test HBAR per-message ceiling.

| Journal entries | HCS sequences | Fees paid (test HBAR) | Authorized maximum (test HBAR) |
| --- | --- | ---: | ---: |
| 17 isolated-default statements | 107–123 | 0.13405174 | 0.255 |
| 63 funding and recovery statements | 124–186 | 0.47401839 | 0.945 |
| 3 supplemental statements | 187–189 | 0.02279182 | 0.045 |

The supplemental entries record hbar1’s 0.041000 test USDC capital grant, its 0.06968052 test HBAR transfer fee and the 0.05976180 test HBAR callback fee for public loan 2. The seed spent 0.63086195 test HBAR publishing all 83 statements. Its balance moved from 1.87726374 to 1.24640179 test HBAR, preserving the 0.30 reset reserve. Outside revenue remained zero. [Per-message native receipts](docs/replay/stage-four-journal.json) · [Public books](https://heirloan.vercel.app/books)

In a production browser test with fourfold CPU throttling, 120 ms of added network latency and 1.5 Mbps download bandwidth, the status register painted its largest element in 2.04 seconds with a warmed source cache. Layout shift was 0.00003 and the measured keyboard interaction took 16 ms. Automated WCAG checks reported no violations at 320, 390 and 1440 pixels. These are lab measurements.
