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
| Borrower, paid application, and credit management lifecycles in Chromium | `bunx playwright install chromium` once, then `bun run test:e2e` |
| ENS catalog and transaction validation | `python3 -B -m unittest discover -s spikes -p 'S5*_test.py'` |
| TypeScript and production web build | `bun run typecheck` checks both workspaces and the root TypeScript scripts. `bun run build` builds the production site. |

The complete command stops at the first failed stage. Building from a cold clone can require network access to fetch the compiler and dependencies. Local credit and payment tests use test fixtures, mock RPC responses and mocked Hedera native services. They run with no wallet credentials. The public proof for HTS, HIP-1215, x402 and ENS is in the [spike receipts](spikes.md). The [product deployment record](product-deployment.md) identifies the live Diamond and the scope of its verification.

The browser suite starts a disposable Anvil node on chain ID 296 and deploys the product Diamond through `DeployHeirloan.s.sol`. Chromium exercises the borrower UI with an injected test wallet and asserts the loan, allowance, and token balance on the local chain. Local fixtures supply test USDC and stand in for Hedera’s native token association and scheduling services. The suite uses no funded testnet account and makes no live writes. GitHub Actions runs it after the project checks.

The application suite runs the real intake and underwriting state machine against temporary SQLite storage, with local fixtures for ENS, facilitator settlement, and the Mirror Node response. It verifies the signed consent, the exact native transfer, a single recorded debit on replay, and the decision and receipt read by application ID.

The management specs use the Diamond and loan payer to check delegation, offers, schedule funding and refunds, token and share allowances, vault transfers, and premium claims. They verify recorded events and before-and-after contract state. The test fixture advances time and confirms a terminal schedule receipt to exercise the funder’s released-balance withdrawal.

The admin browser specs use the same disposable chain for policy and role changes, Diamond cuts, overdue loan finalization, and schedule receipt attestation. Worker callback tests exercise the public router, Durable Object alarms, and SQLite state with fixture responses for external Hedera services. Run just those callbacks with `bun test agent/test/worker-callbacks.test.ts`.

The entry specs check that disconnect blocks wallet writes across tabs without losing a submitted receipt, and that an unused borrower account reaches the application form while an active borrower reaches the actual loan. The nested-name spec verifies the signed ENSIP-28 proof in the real NameSync Worker, then runs its alarm and checks the verified record on reload. The local fixture supplies the external ENS and Hedera RPC reads.

For package replay, use the [scaffold and spike briefs](replay/scaffold-and-spikes.md). Live writes use separate, explicitly invoked scripts and project testnet accounts.

The storage namespace regression reads each product library’s actual Solidity storage pointer, recomputes its ERC-7201 root, and checks its entire 256-slot page against the other product roots and the imported Diamond and Lattice slots. Run `forge test --match-contract StorageNamespacesTest`.

For instrumented coverage, run `forge coverage --ir-minimum --no-match-contract UpgradeLoanRefundsTest --report lcov`, then `forge test --match-contract UpgradeLoanRefundsTest` with the normal compiler profile. The migration test verifies the published CREATE2 address. Instrumentation changes initcode and therefore that address. The normal full suite includes the migration tests.
