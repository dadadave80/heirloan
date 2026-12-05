# Testing Heirloan

Use Foundry, Bun 1.4.5 and Python 3.9 or later. The repository pins Solidity and the recursive Lattice checkout. From the repository root, initialize a fresh clone and run the same check required by protected main.

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run hooks:install
bun run check
```

The hook installer points this clone’s local `core.hooksPath` at the versioned `.githooks` directory. The pre-commit hook checks the working tree, including unstaged changes. GitHub Actions checks the committed pull request merge revision. Its required job is **Foundry project**. The job summary lists modifications, removals and type changes to existing tests relative to the pull request’s merge base. A renamed test appears under its old path. A change to a test draws review attention and carries no penalty by itself.

## Choosing a check

| Check | Command and evidence |
| --- | --- |
| Formatting, compilation and contract size | `forge fmt --check src test spikes script` and `forge build --sizes` |
| Solidity units, fuzzing and invariants | `forge test -vvv`. To reproduce a failing randomized case, retain the failure sequence and rerun the reported test with its seed. |
| Product lifecycle at the Diamond | `forge test --match-contract ProductDiamondTest -vv` |
| Conservation under interleaved operations | `forge test --match-contract LendingInvariantTest -vv`; compare principal, seed capital, earned credit, claims, donations and cash across the two trees. |
| Vault backing and redemptions | `forge test --match-contract VaultInvariantTest -vv` |
| Generated public ABI | Build the contracts, then run `bun scripts/generate-bindings.ts --check`. On an intentional ABI change, regenerate with `bun scripts/generate-bindings.ts`, inspect the diff and stage the published bindings. |
| Agent, walking-skeleton journal, payments and read models | `bun run test` |
| ENS catalog and transaction validation | `python3 -B -m unittest discover -s spikes -p 'S5*_test.py'` |
| TypeScript and production web build | `bun run typecheck` checks both workspaces and the root TypeScript scripts. `bun run build` builds the production site. |

The complete command stops at the first failed stage. Building from a cold clone can require network access to fetch the compiler and dependencies. Local credit and payment tests use test fixtures, mock RPC responses and mocked Hedera native services. They run with no wallet credentials. The public proof for HTS, HIP-1215, x402 and ENS is in the [spike receipts](spikes.md). The [product deployment record](product-deployment.md) identifies the live Diamond and the scope of its verification.

For package replay, use the [scaffold and spike briefs](replay/scaffold-and-spikes.md). Live writes use separate, explicitly invoked scripts and project testnet accounts.
