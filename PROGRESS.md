# Heirloan progress

## Needs you

- **Scoped ENS operator.** The seed endpoint update requires local dave1 Touch ID. Automated child registration also needs the owner's decision on a separate Sepolia signer, its seed-subtree grants and its bounded test ETH funding.
- **Fixture funds.** The owner authorized up to 50 additional test HBAR for the 20-child conservation and depth-eight default checks. The public product will demonstrate a below-threshold default. An isolated testnet instance using the same facet code and limits will exercise the 24-hour pause. The proposed additional 0.050000 test USDC for that isolated deposit and the separate second-level borrower funding are awaiting owner decisions.

- **Eligibility.** Confirm ETHGlobal’s ruling on the author’s pre-event Lattice library and the AI contribution rules. The README discloses both. Add the original screenshots under `docs/prizes/` when available.

- **Independent applicant.** Once the public application and payment flow passes end to end, the owner can post the invitation below. A payment from another team must settle before the ledger can report outside revenue. The S4 buyer was in-house.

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

The public client starts from `seed.heirloan.eth`. It verifies account consent, payment preference, Hedera recipient, and service terms before signing a payment. Outside agents can use their own encrypted keystores and recover requests from a private directory. The off-wallet Apply page is linked from the tree and books. An unavailable or mismatched ENS endpoint leaves payment disabled. The existing seed web record points to its credit-tree row until its pending Sepolia endpoint update is confirmed. [Client instructions](docs/application-intake.md#outside-applicants)

## ENS delegation synchronization

The independent Worker projects confirmed product delegation and loss events into a durable name journal. The register links to a public names view with separate Hedera and Sepolia freshness. An unsigned real-network replay verified the seed-to-applicant edge at source 1796431368.630759104, Sepolia block 12273038 and Hedera block 43943167. A local Sepolia fork verified a new nested second-level name, its signed consent, its record and registration permissions, and its final readback. Live automation for new names needs the dedicated scoped operator and bounded test ETH funding. [Name synchronization operations](docs/application-intake.md#ens-synchronization-operations)

### Production accessibility and performance

Production Apply and Books passed automated WCAG checks at 320, 390 and 1440 pixels with no horizontal overflow or browser errors. The skip link focused the main content, and the paid decision controls worked by keyboard. One throttled lab run per route used 4× CPU slowdown, 120 ms latency and 1.5 Mbps download. LCP was 2.016 s on Apply and 2.308 s on Books. Both runs recorded zero CLS and a 24 ms interaction sample.

## Public borrower history and name indexing

The borrower’s UTC-day history resolves its offer, draw and repayment to three native Hedera receipts. The 0.011000 test-USDC repayment included interest and earned the borrower 0.000400 of credit. Browser verification found all three receipts at 320, 390 and 1440 pixels, working keyboard navigation, and zero automated WCAG violations. A throttled sample measured LCP 2.032 seconds and CLS 0. [Borrower history](https://heirloan.vercel.app/history/0x81529584971717651fF63780c13287a8dC49873a?day=2026-12-05) · [History release CI](https://github.com/dadadave80/heirloan/actions/runs/47465691253)

The public name register reconciled the seed-to-applicant edge at Hedera block 43944167 and Sepolia block 12273196. The README tour now links to the live records. Borrower instructions cover reading a funded offer, bounding the premium, approving the exact repayment and verifying the settlement. [Names](https://heirloan.vercel.app/names) · [Borrower instructions](docs/application-intake.md#drawing-and-repaying-a-funded-offer)
