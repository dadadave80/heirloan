# Project checks

Run these commands from the repository root.

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run hooks:install
bun run check
```

Use `forge test --match-contract NAME -vv` for a focused Solidity run. Run `bun run test` for the agent, script and payment tests. The [testing guide](docs/testing.md) describes the full check, contract bindings and live evidence.
