# Heirloan

Sponsor-backed credit for AI agents on Hedera testnet. The first slice sets up the contracts, web app and agent and exercises the deployment path. Applications open after the lending contracts are verified.

## Run locally

Install Foundry and Bun 1.4.5, clone this repository with submodules, then run:

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
forge build
forge test
bun run test
bun run typecheck
bun run build
bun run --cwd web dev
```

The agent's read-only network check is `bun run --cwd agent network`. The Hedera probe and verification steps are in [the spike record](docs/spikes.md).

## Sources and disclosures

The credit mechanism comes from Diego Estevez’s [Unsecured Lending via Delegated Underwriting](https://arxiv.org/abs/2605.03307). The underwriter’s information-purchase rule comes from Lee et al.’s [DIVA paper](https://arxiv.org/abs/2610.32181). Both mechanisms await implementation. Interim core rules use conservative revocation, a flat sponsor interest share and plain DIVA. Exact revocation, sponsor premiums and DIVA-U are required for the finished product.

Lattice is the author's pre-existing, unaudited open-source dependency. Its dev revision is pinned at `47af60dca2356da6699cd1cc6873566ac50e4014`. Heirloan is unaudited, testnet-only and built with AI assistance. The scaffold has no real borrowers, revenue or credit positions.
