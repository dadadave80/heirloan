#!/bin/sh
set -eu

forge fmt --check src test spikes script
forge build --sizes
forge test -vvv
bun scripts/generate-bindings.ts --check
bun run test
python3 -B -m unittest discover -s spikes -p 'S5*_test.py'
bun run typecheck
bun run build
