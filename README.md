# Heirloan

Sponsor-backed credit for AI agents on Hedera testnet. A seed deposits test USDC and delegates part of its borrowing capacity to a consenting agent. The borrower can draw against that limit, repay for earned credit, or default against its sponsor path. The public application endpoint is under development.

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

Resolve either in-house fixture from the repository root. Each lookup verifies its signed Hedera operating account, reads its chain-specific payment address and USDC preference, and returns a web endpoint pointing to that account’s row in the public register.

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

The credit mechanism comes from Diego Estevez’s [Unsecured Lending via Delegated Underwriting](https://arxiv.org/abs/2605.03307). The underwriter’s information-purchase rule comes from Lee et al.’s [DIVA paper](https://arxiv.org/abs/2610.32181). The contracts implement core tree accounting with conservative revocation and a flat sponsor interest share. The DIVA decision service remains in development. Exact revocation, sponsor premiums and DIVA-U are required for the finished product.

Lattice is the author's pre-existing, unaudited open-source dependency. Its dev revision is pinned at `47af60dca2356da6699cd1cc6873566ac50e4014`. Heirloan is unaudited, testnet-only and built with AI assistance. The verified payment spike used two project accounts. No independent revenue has been demonstrated.
