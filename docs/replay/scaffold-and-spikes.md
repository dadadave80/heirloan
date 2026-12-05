# Replaying the scaffold and five spikes

Each row records a starting revision, the behavior to reproduce and a local acceptance check. Use a separate checkout when comparing implementations. Resolve the pinned submodules and install the frozen Bun lockfile at the selected revision. The first commit contains both the initial scaffold and S1 test, so its original implementation began with an empty repository. For later packages, start from the baseline and implement the brief before running its acceptance command.

| Package | Starting revision | Brief | Check on the resulting implementation |
| --- | --- | --- | --- |
| Scaffold | First commit `174543c` for replay | Build a Foundry project using the pinned Lattice dependency, a Bun agent and a Next.js app. Expose the testnet chain check. | `forge build`, `forge test --match-contract HeirloanAccessTest`, `bun run --cwd agent test` and `bun run --cwd web build`. |
| S1 · Diamond | First commit `174543c` for replay | Initialize the Diamond through the factory, route role and inspection selectors and reject another chain. | `forge test --match-contract S1DiamondTest -vv`. Compare the actual deployment and exact verification evidence in S1. |
| S2 · Custody | `10a835b` | Associate native test USDC, authorize a single base unit, pull it through the Diamond and pay a separate recipient. | `forge test --match-contract S2CustodyTest -vv`. Native receipts must account for both transfers and the zero closing allowance and balance. |
| S3 · Scheduling | `3c55166` | Book an isolated funded payer and an empty control. Validate capacity, native response, callback identity, due time, one-time settlement and refund. | `forge test --match-contract S3ScheduleTest -vv`. Compare the funded callback and failed empty control with the published native receipts. |
| S4 · x402 | `ccdc9da` | Return a testnet USDC challenge, settle a signed native in-house payment and serve the paid request once. | `bun test spikes/S4Payment.test.ts`. Compare the buyer debit and seller credit against the settlement record. |
| S5 · ENS | `57acbe7` | Register the Sepolia parent and nested subnames, set the applicant context and resolve all three agents through the Universal Resolver. | `python3 -B -m unittest discover -s spikes -p 'S5*_test.py'`. Use read-only S5 verification with the recorded public owner and pinned ENS CLI to check live ownership, addresses and context. |

The [spike record](../spikes.md) contains the public evidence and distinctions between in-house fixtures and outside revenue. Local replay never requires fresh registrations, payments or deployments.
