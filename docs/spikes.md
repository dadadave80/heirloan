# Testnet spike evidence

## S1 · Factory deployment

The local test builds a read-only probe Diamond through LatticeFactory, initializes its admin atomically and checks the role through the proxy. The entry point rejects every chain ID except 296. The probe is disposable and holds no funds.

Run a simulation with the intended public admin address, then broadcast with its funded Heirloan testnet keystore:

```sh
forge script spikes/S1Diamond.s.sol:S1Diamond --rpc-url hedera --sig 'run(address)' "$ADMIN" --sender "$ADMIN"
forge script spikes/S1Diamond.s.sol:S1Diamond --rpc-url hedera --sig 'run(address)' "$ADMIN" --sender "$ADMIN" --account "$HEIRLOAN_KEYSTORE" --broadcast --slow
cast call "$DIAMOND" 'hasRole(bytes32,address)(bool)' "$(cast to-bytes32 0)" "$ADMIN" --rpc-url "$HEDERA_RPC_URL"
forge verify-contract "$DIAMOND" lib/lattice/src/Lattice.sol:Lattice --chain-id 296 --verifier sourcify --watch
```

An unsigned run against the Hedera testnet fork at block 43936722 passed the factory, role and selector checks. Foundry estimated 9,958,619 gas across the probe transactions. The simulation used a placeholder admin address and produced no public transaction.

The live acceptance check requires the broadcast receipts, gas for each transaction, a successful role read and a verified Diamond on HashScan. Pending a designated signer. S2–S5 follow in order.
