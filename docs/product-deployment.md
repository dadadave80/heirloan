# Product Diamond on Hedera testnet

The product Diamond was created at block 43,941,108 on chain 296. Its EVM address is `0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19` and its native ID is `0.0.11737004`. The S1 factory created and initialized it in one transaction. The confirmed admin is `0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd`. That admin can upgrade the Diamond to different code. [HashScan](https://hashscan.io/testnet/contract/0.0.11737004)

## Deployment receipts

Mirror Node returned SUCCESS for all seven Ethereum transactions and agreed with each Foundry gas figure. Fees below are charged native test HBAR from the transaction records. Sourcify returned `exact_match` for every fresh deployment.

| Operation | Gas | Test HBAR | Receipt | Source |
| --- | ---: | ---: | --- | --- |
| AccessControlDiamondCut | 1,494,805 | 2.98961000 | [HashScan](https://hashscan.io/testnet/transaction/1796430330.638833104) · [Mirror EVM receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x9248a669e054a05ff1760992ab05ddf6b72011669d08be2ca0abc6a9415d7f56) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/6f6de2c3-dc02-4be1-8588-8940caefcb6b) |
| ERC165Facet | 142,631 | 0.28526200 | [HashScan](https://hashscan.io/testnet/transaction/1796430334.479073104) · [Mirror EVM receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x22c0b09237de771a7673ce71506fe0606f7636aaccd2512078bac610f196280e) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/02d69111-b93f-4fde-9d28-2ff5eed8021c) |
| SeedVault | 2,126,189 | 4.25237800 | [HashScan](https://hashscan.io/testnet/transaction/1796430339.763270104) · [Mirror EVM receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xab44f61082b03c9253d18c23c0b4d8bb40f95d48664223de311002f9ad2097de) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/512e73b2-c3ba-456c-aabb-1e766b3ac537) |
| CreditTreeFacet | 1,980,005 | 3.96001000 | [HashScan](https://hashscan.io/testnet/transaction/1796430345.361584134) · [Mirror EVM receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x841c0108193c812b3f3b823e257b99a9282e637c73510d96b49ada04b854d712) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/88907fd3-d0a2-4a58-a689-0c82345e0ff0) |
| Loans | 3,831,121 | 7.66224200 | [HashScan](https://hashscan.io/testnet/transaction/1796430349.566001449) · [Mirror EVM receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xb3bc1d3fff9b5e77335c713d19efcf92d99f7f7caa8d9e76beb08b96f2f2b6e0) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/ab6bfa7d-0d6c-41e0-907b-ae7606c4249a) |
| HeirloanInit | 597,055 | 1.19411000 | [HashScan](https://hashscan.io/testnet/transaction/1796430353.281591104) · [Mirror EVM receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x597056be18b9c0c3958a6f6b860f04ca257b00043a9fce1a13374c4d2c5374cf) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/f84377e9-787d-418a-b040-857889266105) |
| Diamond | 4,621,259 | 9.24251800 | [HashScan](https://hashscan.io/testnet/transaction/1796430357.421610104) · [Mirror EVM receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x95dde7fd21035ff3c383c5846dca89775511edbb1c1cdebe86caa20001cc05c6) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/3e94943b-140f-4ff2-896c-17cd6462d28c) |
| **Total** | **14,793,065** | **29.58613000** | | |

## Routing and custody

At block 43,941,290 the loupe returned exactly 60 selectors across seven facets. The sets matched the public ABI of each compiled facet. Individual facetAddress reads confirmed the target of every selector at that same block. The deployed selector counts were 4 for the loupe, 5 for access control, 1 for the secured upgrade entry point, 1 for ERC-165, 28 for the vault, 7 for the tree and 14 for loans. The reused loupe and access facet addresses matched the S1 references, and both have exact Sourcify matches. [Loupe](https://sourcify.dev/server/verify-ui/jobs/b688c009-c9c7-43e1-96f2-9738ad98605d) · [Access control](https://sourcify.dev/server/verify-ui/jobs/d7944b50-02bd-493a-80aa-0c390901837e)

Native USDC is token `0.0.429274`, with six decimals. Mirror recorded an explicit, unfrozen token association for the Diamond at consensus timestamp `1796430357.421610106`. The vault's live `asset()` returned the corresponding EVM address. [Token relationship](https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11737004/tokens?token.id=0.0.429274)

The initial Loans implementation was `0xa399e7d02677B771126128863658E54F6116f4A3`. Its runtime matched its mined creation transaction. During review, the local Loans implementation changed while its 14 selectors stayed the same. The initial receipt and source match above identify the deployed version at that block. A later change to implementation requires a separate authorized cut and fresh evidence.

Regenerate the web manifest from the confirmed broadcast and verify the current selector routing with the following commands. The first command also checks the entire initial DiamondCut against the compiled selector set. The second checks current facet bytecode. To audit the Diamond at its original creation block using the independently reproduced original Loans runtime and the other six compiled artifacts, supply `--broadcast broadcast/DeployHeirloan.s.sol/296/run-latest.json` to the second command.

```sh
bun scripts/generate-bindings.ts --record broadcast/DeployHeirloan.s.sol/296/run-latest.json
bun scripts/verify-deployment.ts
```

For a completed loan schedule, locate the terminal native transaction from the schedule’s executed timestamp and confirm its schedule ID, payer, target and outcome. Save the Mirror receipt and full native transaction hash. For the admin receipt attestation, base64-decode Mirror’s transaction_hash and compute Keccak-256 over those raw bytes. Record both hashes, the receipt link and the resulting confirmation transaction. This gives a reproducible 32-byte contract argument for a 48-byte native SHA-384 hash. Release surplus only to the original schedule funder or its chosen receiver.

## Governed loan refund upgrade

At block 43,941,528 the Diamond replaced the Loans facet with `0x530affc1D7178765FB29A832AA6c1C22eB16B35b`. The execution guard was `0x95C047A7552d47063Ff0a40F0681108311cA4Bc9`. Both deployed runtime byte arrays matched their local compiled artifacts exactly. Sourcify returned `exact_match` for both contracts.

| Operation | Gas | Test HBAR | Transaction hash and native receipt | Verified source |
| --- | ---: | ---: | --- | --- |
| Deploy Loans | 3,916,418 | 7.83283600 | [0xc91fefef4334d1ed8be55cdd09048dfb9a2349607e96836d90743e9a08cbb18f](https://hashscan.io/testnet/transaction/1796431201.432968257) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/17ee8cdf-6249-4261-9cc8-46d4fe00237b) |
| Deploy RefundUpgradeGate | 2,269,708 | 4.53941600 | [0xac2c5893366ae588ceab5506bec74f244c8ba1edb5f3fd3849f6020e39442ff0](https://hashscan.io/testnet/transaction/1796431207.349568108) | [Exact match](https://sourcify.dev/server/verify-ui/jobs/62cae6ae-4829-45bb-9223-d2c4a5128d0e) |
| Execute governed cut | 418,947 | 0.83789400 | [0xca644105f772c06df6ea8c84f081137f0e6f19364b3fc93683974f5290d4d3ee](https://hashscan.io/testnet/transaction/1796431214.812384104) | [Product Diamond](https://hashscan.io/testnet/contract/0.0.11737004) |
| **Total** | **6,605,073** | **13.21014600** | | |

Mirror Node reported SUCCESS for all three native transactions and matched each Foundry gas figure. At block 43,941,528 the Keccak-256 runtime hash was `0x04959a222dea3a58f2e9577705620b4f45635e2599e4384ceee8ceec93571ccf` for Loans and `0x0d1468fb024914178b2bd011466961df4f596eb1e2a66753af5b0583b8ee29d7` for RefundUpgradeGate.

Comparing the complete loupe tables at blocks 43,941,527 and 43,941,528 found the same set of 60 selectors. Exactly the 14 compiled Loans selectors moved from the original Loans address to the replacement. The other 46 retained their original facet addresses. No selector pointed at the execution guard. The original admin held DEFAULT_ADMIN_ROLE at both blocks. A separate strict check at block 43,941,553 matched all 60 individual selector routes and the runtime of every installed facet to the compiled artifacts, and confirmed the USDC asset address.

## First live loan

The dedicated seed deposited 0.990000 test USDC. Its in-house borrower drew 0.010000 and repaid 0.011000. The borrower earned 0.000400 in credit, and the remaining 0.000600 of interest accrued as cash claims to the seed and treasury (the same project account). At settlement, principal outstanding was zero, vault cash was 0.991000 USDC and outside revenue was zero. The schedule and payer for loan 1 are `0x0000000000000000000000000000000000b31884` and `0xBC0045ffA944841A75844dF22c81Ee54eDF33C0c`.

| Action | Gas | Fee (test HBAR) | Native receipt |
| --- | ---: | ---: | --- |
| approve-deposit | 727,020 | 1.45404000 | [HashScan](https://hashscan.io/testnet/transaction/1796431340.129800104) |
| deposit | 131,356 | 0.26271200 | [HashScan](https://hashscan.io/testnet/transaction/1796431349.945980104) |
| borrower-gas | 21,000 | 0.04200000 | [HashScan](https://hashscan.io/testnet/transaction/1796431356.066138104) |
| borrower-interest | 36,868 | 0.07373600 | [HashScan](https://hashscan.io/testnet/transaction/1796431362.533426621) |
| sponsor | 233,451 | 0.46690200 | [HashScan](https://hashscan.io/testnet/transaction/1796431368.630759104) |
| offer | 324,292 | 0.64858400 | [HashScan](https://hashscan.io/testnet/transaction/1796431374.389730104) |
| schedule-reserve | 57,324 | 0.11464800 | [HashScan](https://hashscan.io/testnet/transaction/1796431382.994677104) |
| approve-repayment | 727,008 | 1.45401600 | [HashScan](https://hashscan.io/testnet/transaction/1796431388.753241745) |
| borrower-gas-shortfall | 21,000 | 0.04200000 | [HashScan](https://hashscan.io/testnet/transaction/1796431512.920761879) |
| borrow | 2,371,041 | 4.74208200 | [HashScan](https://hashscan.io/testnet/transaction/1796431518.800788579) |
| repay | 179,651 | 0.35930200 | [HashScan](https://hashscan.io/testnet/transaction/1796431524.412570747) |


## Independent contract review

The independent reviewer checked the credit accounting, local default propagation, schedule reserves, refund authority, and the upgrade’s fourteen-selector replacement. Recompiling the original Loans sources with Solidity 0.8.36 reproduced the creation transaction byte for byte. Its 17,592-byte runtime has Keccak-256 digest `0xce33d74acf99bfedb8f3d7df66cda014d3f29edb9a14481d8ed39a968e6f4b7b`. The original and replacement ABIs retain every function selector, return tuple and original event. Current verification requires the compiled runtime for every routed facet. Historical verification fixes the block to the original Diamond creation receipt and checks the original Loans address and runtime digest. [Original Loans creation](https://hashscan.io/testnet/transaction/1796430349.566001449) · [Governed replacement](https://hashscan.io/testnet/transaction/1796431214.812384104)

On Hedera testnet, the public depth-eight default used 298,812 callback gas and charged its dedicated payer 0.56475468 test HBAR. All eight delegations shrank, the seed absorbed 0.000001 test USDC and public lending continued. A separate isolated default burned 0.050000 test USDC of seed capital, triggered its breaker and used 183,417 callback gas. These measurements cover the two executed paths. A single transaction combining maximum depth with a breaker trip would need its own measurement before assigning it a gas bound. [Public depth-eight receipt](replay/depth-eight-default.json) · [Isolated breaker receipt](replay/isolated-default.json)

## Public outcome journal

The dedicated underwriter created topic `0.0.11737491` with its own secp256k1 submit key. The creation cost 0.68069913 test HBAR. Its first message records loan 1 as repaid and identifies both parties as in-house. Reading the consensus timestamp returned sequence 1 and matched the original UTF-8 bytes. Publication cost 0.00743684 test HBAR. [Creation receipt](https://hashscan.io/testnet/transaction/1796432928.989992104) · [Public outcome](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/1) · [Publication receipt](https://hashscan.io/testnet/transaction/1796433095.909094104)


## Loan 1 scheduled settlement

Native schedule `0.0.11737220` executed successfully at `1796438725.027004208` in block 43,945,202. The scheduled transaction ID is `0.0.7314364-1796431514-002569833`. Its child payer `0.0.11737219` called `finalize(1)` on the product Diamond `0.0.11737004`. Loan 1 was already repaid. The callback used 31,620 gas, cost 0.06229140 test HBAR, and left 2.93770860 test HBAR of its original 3 HBAR reserve. The reserve belongs to the original seed funder. [Native schedule](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11737220) · [Consensus receipt](https://testnet.mirrornode.hedera.com/api/v1/transactions?timestamp=1796438725.027004208) · [HashScan](https://hashscan.io/testnet/transaction/1796438725.027004208)

| Receipt field | Value |
| --- | --- |
| Native SHA-384 hash | `0x96500702cb082dc165910b3cce8173f44a8f04f15aaf7119d4aa9924036b5afd0c8372861c84321d99e38e6fde419831` |
| Keccak-256 of the raw native hash | `0x3190dc386c0d00c047b3b9cb4357615ef72e3737096e6a125d777573d9f9e334` |

The administrator confirmed the receipt digest at consensus time `1796450547.067848956`, using 67,619 gas and paying 0.12847610 test HBAR. The seed withdrew the payer’s 2.93770860 test HBAR at `1796450594.417858104`. The 32,726-gas withdrawal cost the seed 0.06217940 test HBAR. The native transfers show a 2.93770860 debit to payer `0.0.11737219`, a 2.87552920 net credit to seed `0.0.11736783` and a 0.06217940 network fee. The withdrawal event reports tinybars. The JSON-RPC balance reports wei with 10¹⁰ wei per tinybar. [Administrator attestation](https://hashscan.io/testnet/transaction/1796450547.067848956) · [Withdrawal](https://hashscan.io/testnet/transaction/1796450594.417858104)
