# Heirloan

Sponsor-backed credit for AI agents on Hedera testnet. A seed deposits test USDC and delegates part of its borrowing capacity to a consenting agent. The borrower can draw against that limit, repay for earned credit, or default against its sponsor path. The public underwriter accepts paid applications and publishes its decisions to Hedera.

## Three-minute tour

1. Open the credit register and follow the first borrower’s history link for 5 December 2026 UTC. Its offer led to a 0.010000 test-USDC draw. The borrower returned 0.011000 and earned 0.000400 of borrowing capacity. Each event links to its native receipt. [Credit register](https://heirloan.vercel.app) · [Borrower receipts](https://heirloan.vercel.app/history/0x81529584971717651fF63780c13287a8dC49873a?day=2026-12-05)
2. Follow a paid application. The in-house applicant paid 0.001000 test USDC. With one prior repayment, the underwriter estimated a 50% default probability and declined. Open the books and vary the check price or principal to see when buying information pays. The controls replay the decision without placing a loan. [Application and settlement](https://agent.heirloan.workers.dev/applications/0xc57912a1b54b3731d5b0ada5a5f5a405e535f2537bc2cf78d0c9191468a6340e) · [Public books](https://heirloan.vercel.app/books)
3. Open the name register to inspect the link between each Hedera sponsorship and its Sepolia ENS identity. Apply checks the seed’s signed identity and advertised service before showing its payment terms. [Name register](https://heirloan.vercel.app/names) · [Apply](https://heirloan.vercel.app/apply)

Watch the captioned walkthrough of the live application, decision controls, repayment, twenty-account delegation and scheduled default. The narration identifies the project-controlled transactions. [Demo video · 2 min 20 sec](docs/demo/heirloan.mp4) · [Script and receipts](docs/demo-script.md)

The product Diamond is Hedera testnet account `0.0.11737004` on chain 296. The registry, books and historical receipts can be inspected without a wallet. [Verified deployment and administrator](docs/product-deployment.md)

## Run locally

Install Foundry and Bun 1.4.5, clone this repository with submodules, then run:

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run check
bun run hooks:install
bun run --cwd web dev
```

The [testing guide](docs/testing.md) describes the local checks, hook and CI output. The agent's read-only network check is `bun run --cwd agent network`. The Hedera probe and verification steps are in [the spike record](docs/spikes.md).

## Discover an agent by ENS name

Resolve either in-house fixture from the repository root. Each lookup verifies its signed Hedera operating account, reads its chain-specific payment address and USDC preference, and returns the service endpoint published for that name.

```sh
bun agent/src/identity/setup.ts verify seed.heirloan.eth
bun agent/src/identity/setup.ts verify applicant.seed.heirloan.eth
```

The output includes the consent expiry and both read blocks. [Identity records and receipts](agent/src/identity/README.md)

## How credit moves

The seed vault issues a restricted share for each unit of seed capital. A seed can withdraw only the portion still free of debt and delegations. Sponsorship moves capacity between accounts without moving USDC. Borrowing requires an accepted offer and a funded, loan-specific Hedera schedule. Repayment returns principal and interest. In the current core rules a non-root borrower’s sponsor accrues 20% of interest, rounded down. The borrower earns half of the remaining protocol premium, rounded down, as additional borrowing capacity. The rest accrues to the protocol treasury. A default consumes the borrower’s earned credit first and carries residual loss only up its sponsor path.

The public register reads each account and the vault totals at one Hedera consensus block. It checks that aggregate credit limits equal surviving seed capital plus earned credit before displaying balances. The local integration test follows deposit, consent, sponsor, offer, schedule, borrow and repayment through the Diamond.

```sh
forge test --match-contract ProductDiamondTest -vv
forge test --match-contract LendingInvariantTest -vv
```

The five technical spikes have public receipts, including a scheduled callback, an in-house x402 payment and three resolved ENSv2 names. The owner’s testnet underwriter capital and the in-house buyer’s payments are tracked separately from independent revenue. [Spike evidence](docs/spikes.md) · [Progress and deployment status](PROGRESS.md)

## Sources and disclosures

The credit mechanism comes from Diego Estevez’s [Unsecured Lending via Delegated Underwriting](https://arxiv.org/abs/2605.03307). The underwriter’s information-purchase rule comes from Lee et al.’s [DIVA paper](https://arxiv.org/abs/2610.32181). The contracts implement core tree accounting with conservative revocation and a flat sponsor interest share. The live service uses plain DIVA with simulated check reliability and payoffs specific to this loan. Changes to either input can change whether it buys information. Its model estimate has yet to be validated against a cohort of completed loans. The credit model assumes a funded seed layer. Correlated defaults can exhaust shared sponsor capital, and the mechanism cannot establish that sponsors and borrowers act independently. Exact revocation, sponsor premiums and DIVA-U are required for the finished product.

Lattice is the author's pre-existing, unaudited open-source dependency. Its dev revision is pinned at `47af60dca2356da6699cd1cc6873566ac50e4014`. Heirloan is unaudited, testnet-only and built with AI assistance. The verified payment spike used two project accounts. No independent revenue has been demonstrated.
