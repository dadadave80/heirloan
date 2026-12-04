# Heirloan progress

## Needs you

- **Public source.** Explicit approval is needed to publish the Heirloan scaffold and its committed history to the public GitHub repository dadadave80/heirloan. Automatic approval review blocked public disclosure. Local commits are the default until approved. This gates hosted CI and branch protection.

- **Hedera deployment.** Designate the funded testnet ECDSA keystore alias and public admin address for Heirloan, or configure a project-specific signer locally. No project signer is configured. S1 stays at simulation until the intended account can sign. Keep passwords and keys local.
- **Eligibility.** Confirm ETHGlobal’s ruling on the author’s pre-event Lattice library and the AI contribution rules. The README discloses both. Add the original screenshots under `docs/prizes/` when available.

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

- The [production scaffold](https://heirloan.vercel.app) returned HTTP 200 without credentials and served the Heirloan heading.
- S1 passed an unsigned simulation on a chain 296 fork at block 43936722. Foundry estimated 9,958,619 gas. Broadcast and source verification remain open.

- Confirmed Lattice dev at `47af60dca2356da6699cd1cc6873566ac50e4014` and installed the recursive submodules.
- Foundry 1.10.1 and Bun 1.4.5. Formatting, contract build, three Forge tests, one Bun test, both workspace typechecks and the Next.js production build passed. The agent independently read Hedera testnet chain ID 296.
- The S1 probe creates and initializes a Diamond through LatticeFactory locally and checks role and selector routing. Live verification requires receipts and a Sourcify match. See [spike evidence](docs/spikes.md).

## Next

Broadcast S1 with the designated signer, verify the Diamond and record transaction hashes and gas. Then run S2 through S5 in order. The landing page is the scaffold; lending is pending.
