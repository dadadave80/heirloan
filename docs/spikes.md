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

**Passed on Hedera testnet.** Diamond [0.0.11735654](https://hashscan.io/testnet/contract/0.0.11735654) is `0x9a98B81Fbf4ce94A78f74f1A1987F0182367800E`. Sourcify reported [an exact source match](https://sourcify.dev/server/verify-ui/jobs/4c6651f6-6085-414c-b77f-6494d3f4e8a0). The DEFAULT_ADMIN_ROLE read returned true for `0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd`. The loupe resolved hasRole to `0x23CB5cd508A9604F958fCd8316279C3f3b5cCDCF`. S2 can reuse this Diamond’s loupe and factory `0xB4706aAf35D64Cc2ab9e67daAC1cad94101280a2`.

All six receipt statuses and gas totals matched the Mirror Node results.

| Operation | Gas used | Transaction |
| --- | ---: | --- |
| LatticeRegistry | 1,680,957 | [0xa1acf2d27c22ce50da2b132bac7c9478f2f70b7bae98c375b0a9d5b1a4ecaf49](https://hashscan.io/testnet/transaction/1796422359.614929104) |
| LatticeFactory | 2,911,472 | [0x8c2396c928b3fbace033de9d27a348a6032ddb761339441a8f6816822af8d1b0](https://hashscan.io/testnet/transaction/1796422364.107210501) |
| DiamondLoupeFacet | 505,535 | [0x3e5ccc285c70aefdeb7724e0ec992925db1df96a104034effaad3046004e0722](https://hashscan.io/testnet/transaction/1796422368.434836104) |
| HeirloanAccess | 394,439 | [0x713aaa7e7349effcffaed31e6aad6e543acffa806c49053061f5004aba311697](https://hashscan.io/testnet/transaction/1796422372.178384671) |
| AccessControlInit | 258,832 | [0xcfd9988d0236068dfc522412181839f8c339aa21952a2993fb951755dbd81ec8](https://hashscan.io/testnet/transaction/1796422376.259695104) |
| Factory deployStrict | 1,797,367 | [0xb6203f38d0d3b7ce0394740f0ad17ce62b8398648cf79904b88843d140a7cd0e](https://hashscan.io/testnet/transaction/1796422380.459613104) |
| **Total** | **7,548,602** | |

## S2 · Native USDC custody

The disposable S2 Diamond calls the Token Service to associate itself with Circle testnet USDC (0.0.429274). An approved transfer must reach the Diamond and a subsequent payout must reach a distinct recipient. Local tests cover both transfers, failed association and unauthorized payout. The live pull and payout passed.

The S2 Diamond was deployed on chain 296 at [0.0.11735667](https://hashscan.io/testnet/contract/0.0.11735667), EVM address `0xf60BDD6a24051040528cC8A5E603492c48a0d6Ab`.

- Custody facet used 376,941 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xf9961e47fbc1fbe8ef019e3a2d9ea6996d23789abc8a445cfaac625c2f54cb85)
- Factory deployment used 1,773,233 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xb9ffb121bf5d59933fbf846cc14e09e1597aed3e70a534a1e282f162077744c2)
- The Diamond explicitly associated with native USDC in 734,644 gas. Mirror Node reports an unfrozen association, zero balance and six token decimals. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xab05ef655284eaabad54b5bca8e81aa2667934026ddd22424ac76662add0edbc)
- The first explicit signer association used its full 650,000 gas limit and reverted with `INSUFFICIENT_GAS`. A fresh estimate was 770,094; the retry used a 1,100,000 gas limit. [Failed receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x13073392a0341a910908fa59827c324ef2124958e57a91af5d09e67c5776dcfb)
- The signer association succeeded with 726,488 gas. Mirror Node confirmed an explicit, unfrozen association with token 0.0.429274. At this checkpoint its balance was zero and the account had no pending airdrops. [Receipt](https://hashscan.io/testnet/transaction/1796423649.996900687)
- The signer received 6.000000 native test USDC from 0.0.6495762. Mirror Node confirmed 6,000,000 base units. This transfer funds the test. [Funding receipt](https://hashscan.io/testnet/transaction/1796424673.422110330)
- Signer approval succeeded for one base unit with 726,996 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x3181f367a20c72b78c7761833ce887b69158f482aa2321a89192cdc989579506)
- Diamond pull succeeded for one base unit with 47,341 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x877999ea7f9e8627977891d38de95ebacaa0e60a74a533619ffb93bed8f75a93)
- After the pull, balanceOf(Diamond) returned 1 and allowance(signer, Diamond) returned 0.
- The Diamond paid one base unit to 0.0.6495762. The native token emitted the transfer from the Diamond to the recipient, and the closing Diamond balance was zero. Gas used was 47,876. [Payout receipt](https://hashscan.io/testnet/transaction/1796425773.381037634)

**Decision.** Use native testnet USDC for the vault. S2 demonstrated association, approval, custody and payout through a Lattice Diamond.

## S3 · Scheduled callback

The Diamond creates a fresh payer for each trial. That payer makes an ordinary call to the Hedera Schedule Service at 0x16b, reserving a callback to the Diamond 60 seconds later. This isolates the trial balances and avoids booking directly from a delegated facet frame, a path that previously produced a payer-signature failure on testnet. [Hiero issue 27263](https://github.com/hiero-ledger/hiero-consensus-node/issues/27263)

Run the funded case with `start(false)` and test HBAR, then the empty case with `start(true)` and zero value. The Booked event identifies the payer, schedule and due second. Read the native schedule and scheduled transaction from Mirror Node after expiry. Check `status(payer)` against the native receipt and Fired event. A booking receipt alone does not establish execution. Record the booking fee and scheduled transaction fee separately, and refund any unused reserve only after the native terminal result.

The local suite checks capacity rejection, a rejected booking returning the reserve, callback eligibility, expiry and replay. Testnet outcomes follow.

**Live deployment.** The S3 Diamond is [0.0.11736286](https://hashscan.io/testnet/contract/0.0.11736286), EVM address `0x157c8d81CeCdFCF6aD850ef4362a900a432792AA`.

- S3ScheduleFacet deployment used 780,332 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x5873514178f46c021baadb593f63ddda4ad3bae028dd6e75ba192ec6d057bbb4)
- Factory deployment used 1,773,221 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x64a8d5dee592bb6a603f4b4042e18bf9f339abea3d4a96753404659fde4f6318)
- Funded booking created schedule 0.0.11736307 for payer 0.0.11736306. The transaction used 1,802,134 gas and cost 3.29790522 test HBAR. The separate execution reserve was 3 test HBAR. [Booking receipt](https://hashscan.io/testnet/transaction/1796426193.823083550)
- The funded schedule reached the Diamond 78.994258 ms after expiry. The original facet reverted with UnexpectedCallback. Mirror Node reported the relay as the caller while charging the payer 0.05238192 test HBAR. [Scheduled call result](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11736286/results/1796426252.078994258)
- The zero-reserve schedule also booked successfully. At execution, Hedera reported INSUFFICIENT_PAYER_BALANCE, charged zero, and the Diamond recorded no callback. [Schedule](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11736318) · [Execution](https://hashscan.io/testnet/transaction/1796426278.158597176)

The revised callback accepts a trial identifier encoded by its payer when booking. Anyone can finalize that specific booked trial once due. The contract rejects early, unknown and repeated finalizations. For this spike, only a successful native scheduled receipt with a matching Fired event counts as evidence of autonomous execution.

**Trial identifier rerun.** The native callback supplied the registered trial identifier on [Diamond 0.0.11736343](https://hashscan.io/testnet/contract/0.0.11736343). It still reverted. The booking used 1,805,605 gas and cost 3.30425715 test HBAR. The scheduled execution used 29,169 gas and cost 0.05337927 test HBAR. The contract due time was 1796426636; the native execution timestamp was 1796426636.015802119. The containing block began at 1796426635.479487104. This suggests an EVM block time boundary may explain the rejection. The next trial schedules eight seconds after the contractual due time and retains the strict contract-side due check. [Booking](https://hashscan.io/testnet/transaction/1796426576.617650104) · [Execution](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11736343/results/1796426636.015802119) · [Block](https://testnet.mirrornode.hedera.com/api/v1/blocks/43939288)

**Passed on Hedera testnet.** The funded trial on [Diamond 0.0.11736423](https://hashscan.io/testnet/contract/0.0.11736423) booked [schedule 0.0.11736425](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11736425). Booking used 1,817,100 gas and cost 3.32529300 test HBAR. Native execution used 53,641 gas and cost the payer 0.09816303 test HBAR. The network executed 70 ms after native expiry. The Fired event and status read agreed on due second 1796426866 and EVM completion second 1796426872. The native scheduled receipt records SUCCESS. [Booking](https://hashscan.io/testnet/transaction/1796426808.339502203) · [Execution](https://hashscan.io/testnet/transaction/1796426874.070073865)

**Decision.** Keep a funded schedule payer, check service capacity and booking responses, and schedule after the due boundary to tolerate the observed native/EVM timestamp difference. Eight seconds worked in this trial. Validate the margin under load before treating it as a production bound. The empty-payer control confirmed that booking alone does not guarantee execution.

## S4 · Paid HTTP request

The Blocky402 testnet facilitator advertises x402 v2 exact payments on hedera:testnet with native cryptoTransfer and fee payer 0.0.7162784. The isolated buyer 0.0.11736454 and the seller 0.0.10499114 belong to the project. All payment evidence here is in-house.

- Buyer activation used 607,856 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x396e1d0ffa4e5b341da43244535c2d91eda6de2788455c8e7caaeb7f37299ee8)
- Buyer USDC association used 726,488 gas. [Receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x8515d6486345ede8ba35359bca163ffdfb75f3d4c1a53befeac3a0ec1dbd38d1)

**Passed on Hedera testnet.** The buyer received 0.010000 test USDC, made an unpaid GET that returned 402, then resubmitted with its signed x402 proof and received HTTP 200. Mirror Node independently confirms the buyer debit and seller credit of 10,000 base units. The native transaction fee was 0.02371387 test HBAR. Both accounts are in-house, so the transfer contributes no outside revenue. [Buyer funding](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x8ba4157140b44fe4e19672372943eecd1e78f3b34f239b2fb09f41baee9bdf00) · [Settled payment](https://hashscan.io/testnet/transaction/1796427238.510220488)

**Decision.** Use the facilitator’s advertised cryptoTransfer flow and native USDC for paid endpoints. Recheck the supported scheme and fee payer at runtime.

## S5 · Nested ENSv2 names on Sepolia

At Sepolia block 12272490, heirloan.eth was available. The one-year quote was 8.000021 ENS MockUSDC. The designated owner is `0xDAdaDA4E8038641212262Fd94E816d4A57CDC751`. At preflight it held 3.999788393379347244 test ETH and zero MockUSDC.

The runner reads the [ENS deployment catalog](https://docs.ens.domains/learn/deployments/) and uses the official [ENS CLI revision](https://github.com/ensdomains/ens-cli/tree/9aa8a8cc3d5804b0c094babce135fed3089646c2) to prepare calldata and resolve names with viem through Sepolia’s Universal Resolver. Set ENS_CLI_DIR to that checkout after installing its frozen Bun lockfile. The check and verify modes are read-only. The run mode registers the parent, creates seed.heirloan.eth and applicant.seed.heirloan.eth, and writes an agent-context record on the applicant.

ENSIP-28 can describe an ECDSA-controlled Hedera EVM address using EVM chain ID 296 and account-signed consent. ENSIP-31 can identify Hedera and the native USDC ERC-20 address for payment preferences. These are representation findings; live consent and payment-preference records belong to the product integration. [ENSIP-28](https://docs.ens.domains/ensip/28/) · [ENSIP-31](https://docs.ens.domains/ensip/31/)

The registrar accepted the one-year reveal. The runner then set the parent address, installed the two subregistries, created the nested names and set their addresses. Each receipt below returned success on Sepolia.

| Name | Registry transaction | Address record |
| --- | --- | --- |
| heirloan.eth | [Reveal](https://sepolia.etherscan.io/tx/0xb3dfb42e4cea8bf94ef49a818de8b05c149f7a799e0aa5592c796cf076cd8a59) | [Set address](https://sepolia.etherscan.io/tx/0xdf1ca612070afde6b7c24a21474e14ea257167007cd39503e970b8b159d0ebfe) |
| seed.heirloan.eth | [Create](https://sepolia.etherscan.io/tx/0xe22068052c5e6fe9527d5946a892d852c127a28c04cf98255013e859769ae589) | [Set address](https://sepolia.etherscan.io/tx/0x4c982c0e2614aeb161d6a34afba6527f34a46a4f93cf55fedd4459c0f3bb69a3) |
| applicant.seed.heirloan.eth | [Create](https://sepolia.etherscan.io/tx/0x95e04a544147afbaf39d7fc95e814ced5d1a064a167e02ba1bf8a169a85d4471) | [Set address](https://sepolia.etherscan.io/tx/0x5df8fe068df00f3201e4dc118762798acc3779cbe0e6128a8ec5a7df38bd39be) |

**Passed on Sepolia.** All three ENSv2 registrations reported the designated owner, and viem resolved each address to that owner. The applicant text read returned exactly “Heirloan's in-house credit applicant on Hedera testnet.” [ENSIP-26 record transaction](https://sepolia.etherscan.io/tx/0xf9a72259b516f12908915b9812ad81367a9e112c404ecedf534ceccfe4900719)

**Decision.** Use nested ENSv2 registries for sponsor relationships and verify records through the Universal Resolver. This spike establishes the Sepolia naming path. Product agents still need their own Hedera address records and consent.
