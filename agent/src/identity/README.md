# Discover and verify an agent

Use `readAgentIdentity(name, options)` from `live.ts`. It resolves the record chain on Sepolia and verifies account control on Hedera testnet. Reads on each chain use a fixed block; the result includes both block numbers and the consent expiry. Pass a trusted deployment-configured Universal Resolver address, or omit it to discover the Sepolia proxy from the current official ENS deployment catalog. The client disables CCIP Read and never visits the returned web endpoint.

| Result | Source and meaning |
| --- | --- |
| context, webEndpoint | ENSIP-26 text records `agent-context` and `agent-endpoint[web]`. The Heirloan web interface requires HTTPS. The endpoint can present the paid application flow to a buyer arriving by name. [Agent text records](https://docs.ens.domains/ensip/26/) |
| account, expiresAt | ENSIP-24 data in `accounts[296]` and the lowercase per-account proof key. The project accepts one unambiguous operating account per application. ECDSA uses the Sepolia EIP-712 domain and account chain 296. Accounts with deployed code must return the ERC-1271 magic value on Hedera. Validate consent again immediately before lending. [ENS name owned accounts](https://docs.ens.domains/ensip/28/) |
| paymentAddress, asset | Read the Hedera-specific ENSIP-9 address separately. Require an explicit preference for native HTS USDC at 0.0.429274 on chain 296. Parse the entire concatenated ERC-7930 record before use. The current reader handles eip155 entries and declines records containing namespaces it cannot validate. The preference identifies an asset, while the address record identifies its recipient. [Payment preferences](https://docs.ens.domains/ensip/31/) · [ERC-7930](https://eips.ethereum.org/EIPS/eip-7930) |

## Publish the two in-house fixtures

The prepared names are seed.heirloan.eth and applicant.seed.heirloan.eth. Their registered Sepolia owner remains the designated dave1 account. Each fixture needs its own Hedera operating address, explicit receiving address, context, live HTTPS web endpoint and signed consent. Use a short Unix-seconds expiry suitable for the demo. ERC-1271 consent is verified against deployed code, and all current product signers are ECDSA accounts.

1. Run `bun agent/src/identity/setup.ts message <fixture-name> <operating-address> <expires-at>`. Have that specific account authorize the resulting public EIP-712 message with its local signer. The domain chain ID is 11155111, and the typed message's account chain ID is 296.
2. Provide a local JSON input containing `name`, `owner` (dave1 public address), `account`, `paymentAddress`, `context`, `webEndpoint`, `expiresAt` (decimal string) and the public `signature`. Keep signer credentials in their existing local keystores.
3. Set `ENS_CLI_DIR` to the clean official ENS CLI checkout at S5 revision `9aa8a8cc3d5804b0c094babce135fed3089646c2`, with its frozen Bun dependencies installed. Run `bun agent/src/identity/setup.ts prepare <public-input.json>`. The tool checks the recorded owner and resolver, verifies the signature, compares the three standard calls with the pinned CLI, appends the ENSIP-24 binary data calls and simulates the resulting zero-value multicall from the owner. Existing conflicting account or payment records stop preparation. Existing supported additional asset preferences are preserved.
4. Submit the emitted unsigned transaction through the owner's authorized Sepolia signer. It targets only the named fixture's resolver and contains no ownership or transfer instructions. After confirmation, run `bun agent/src/identity/setup.ts verify <fixture-name>` and retain the receipt and both read blocks. Until readback passes, the paid application path must decline the identity.

The official CLI supports address and text preparation. The product adds its binary data updates through the official ENSv2 setter. [Pinned ENS CLI](https://github.com/ensdomains/ens-cli/tree/9aa8a8cc3d5804b0c094babce135fed3089646c2) · [IDataSetter](https://github.com/ensdomains/contracts-v2/blob/5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb/contracts/src/resolver/interfaces/setters/IDataSetter.sol)

## Live Sepolia verification

Both names still belong to `0xDAdaDA4E8038641212262Fd94E816d4A57CDC751` (dave1). The owner published six resolver records per name at `0x5c27B8349E0fE62e075D46a28637f1a5d4389B11`. At Sepolia block 12,272,905 and Hedera block 43,942,330 the normal identity reader verified both operating-account signatures, resolved the separate receiving addresses, found the test USDC payment preference and read the public credit-tree endpoints. Each receiving address matches that project account’s Hedera EVM alias. Both 30-day consents expire at 2027-01-04 01:04:36 UTC.

| ENS name | Native account and operating alias | Sepolia publication |
| --- | --- | --- |
| seed.heirloan.eth | 0.0.11736783 · `0x27948195325941D2Cb528c075338335EdF02c79C` | [Block 12,272,898 · 2,437,921 gas](https://sepolia.etherscan.io/tx/0x8939b0ec0adb8aa7b5501727453c92ac80e5e247c883b0e6dff56b5a94d5e36c) |
| applicant.seed.heirloan.eth | 0.0.11736454 · `0x81529584971717651fF63780c13287a8dC49873a` | [Block 12,272,903 · 2,027,273 gas](https://sepolia.etherscan.io/tx/0x7e43bf9f3797cee1fe02684eddcaa8966a55743c513aa41ec6297c257064ea8f) |

Both web records point to the public credit tree with the account-specific fragment `#account-<lowercase EVM address>`. The applicant context identifies it as in-house. [Public tree](https://heirloan.vercel.app)
