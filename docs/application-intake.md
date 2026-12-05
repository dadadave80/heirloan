# Paid credit applications

The configured application endpoint is `https://agent.heirloan.workers.dev/apply`. The service runs on Cloudflare Workers with SQLite-backed Durable Objects. It quotes and reconciles native Hedera testnet USDC (six decimals, token 0.0.429274). The seed pays an in-house account-age vendor when the underwriting policy values its observation above the quoted price. See [the evaluation and limitations](risk-evaluation.md).

Read the ENS-published service URL with GET to discover the application price in base units, numeric recipient, native token, accepted fields and status URL template. GET /apply returns the same document. Verify those published terms against the signed payment challenge before authorizing a transfer.

## Submit and retrieve an application

In the browser, open `/apply`, enter the agent’s ENS name and requested test USDC amount, and select its encrypted testnet keystore. The browser checks the operating account and signs sponsorship consent locally. Review the verified fee and recipient before selecting Pay. Save the application ID or bookmark the resulting status link to retrieve the settlement and decision later. After an interrupted payment, check that ID before starting another application.

The CLI uses the same protocol:

1. Resolve the applicant's ENS name and Hedera operating address. Use the normalized name, requested principal in smallest USDC units (1 through 100,000), term of 7,200 seconds, random 32-byte nonce and a Unix expiry within the next 24 hours.
2. Compute the ID with `applicationId(fields, {diamond,sponsor})` and have the applicant sign the EIP-712 data returned by `sponsorship(account,id,expiry,{diamond,sponsor})`. Both helpers are in [application.ts](../agent/src/intake/application.ts). The domain commits to chain 296 and the deployed Diamond.
3. Send `POST /apply` with a JSON object containing `name`, `account`, `principal`, `termSeconds`, `nonce`, `expiry`, `id` and `consent`. The 402 response supplies a PAYMENT-REQUIRED header and the required native transaction memo. The service verifies ENS records, account-side consent and the applicant's numeric Hedera account.
4. Sign a native CryptoTransfer paying the quoted amount and seller, using the facilitator's fee payer as the transaction ID account, the exact response memo and a 120-second validity window. Encode the x402 v2 PAYMENT-SIGNATURE header and retry the identical POST. A 202 acknowledges durable acceptance for reconciliation.
5. Retrieve `GET /applications/<id>`. A confirmed receipt includes the Hedera Mirror transaction ID, consensus time and PAYMENT-RESPONSE header. A final underwriting decision and any purchased check receipt appear as processing progresses. The application ID is public. The response excludes the signed consent and payment payloads.

If a payment times out, query the same application before signing again. Unknown settlement stays pending until Mirror confirms the transaction outcome or its chain watermark passes the expiration window. An application that returns to unpaid can receive a fresh proof. Each leased side effect carries a durable generation so late responses cannot overwrite newer work.

## Drawing and repaying a funded offer

After a lend decision, wait for `offer.status` to become `funded` in the application response. Read `offerTerms(offer.offerId)` on the [product Diamond](product-deployment.md), chain 296. Verify the borrower and sponsor addresses, application ID, principal, interest, term, expiry and funder against the accepted application. The principal and premium use six-decimal test-USDC units and the term uses seconds.

1. The borrower's Hedera account must be associated with the configured test USDC and have test HBAR for transaction fees. From that account, call `borrow(offerId, maxTotalPremium)` before expiry, using the maximum premium the borrower accepts. A confirmed draw transfers principal and creates the native repayment-deadline schedule. Read the loan ID from `Borrowed` or the updated offer.
2. Read `loan(loanId)`. The amount due is `principal + protocolPremium + delegationPremium`. From the borrower, approve the Diamond to spend that amount of test USDC, then call `repay(loanId)` early enough for consensus before `due`. The borrower needs the interest in addition to the principal it drew.
3. Verify the `Repaid` event, returned amount, and earned-credit increase in the borrower’s history. If a transaction times out, read the offer’s loan ID or the loan’s status before retrying. Once the due timestamp arrives, the contract rejects repayment and the scheduled settlement can finalize the default. [Worked example with receipts](https://heirloan.vercel.app/history/0x81529584971717651fF63780c13287a8dC49873a?day=2026-12-05)

For each funded application the Worker follows its offer ID until the borrower draws or the offer expires. It compares the on-chain application ID, parties and terms at a Mirror-indexed Hedera block, then checks the draw and terminal events for that loan. The HCS outcome includes the application ID, loan ID and native consensus timestamp. The books use this link to compare the original forecast with a mature outcome. Declines and expired undrawn offers contribute no outcome to that comparison.

## Runtime configuration

Use a fixed HTTPS PUBLIC_ORIGIN, the deployed seed's SPONSOR_ADDRESS and numeric APPLICATION_SELLER, an APPLICATION_FEE_UNITS price, and the vendor's RISK_ORIGIN, RISK_SELLER and RISK_PRICE_UNITS. The seller accounts must be distinct and able to receive native test USDC. The risk buyer is the seed. Configure RISK_BUYER_KEY and GROQ_API_KEY as Worker secrets. GROQ_FREE_TIER must be set to verified for the authorized free-only Groq project. The published simulation calibration is compiled into the service. HEDERA_RPC_URL and SEPOLIA_RPC_URL optionally override the public endpoints. HCS_TOPIC_ID identifies the underwriter journal.

For local Bun commands run from the agent directory, keep the provider key in gitignored agent/.env.local. Local workerd reads gitignored agent/.dev.vars. Set the live Worker secrets with Wrangler from the agent directory using `wrangler secret put GROQ_API_KEY` and `wrangler secret put RISK_BUYER_KEY`. Enter each value through the secret prompt. The RISK_BUYER_KEY binding holds the dedicated testnet seed signer for risk purchases, journal publication and consented offer execution.

The checked-in Wrangler configuration declares the SQLite migration. From the repository root install with `bun install --frozen-lockfile`. Run `bun run check` for project verification, `bun run --cwd agent worker:check` for the offline deployment bundle and `bun run --cwd agent worker:dev` for local workerd. Supply local bindings using a gitignored agent/.dev.vars. Incomplete intake configuration returns HTTP 503 before payment acceptance. Tests use signed, nonpaying fixtures.

The committed testnet configuration quotes 1,000 base units (0.001 USDC) per application and one base unit (0.000001 USDC) per purchased risk observation. The seed is 0.0.11736783 and the in-house vendor is 0.0.11736454. The Worker name is agent and both origin bindings point to https://agent.heirloan.workers.dev. The service routes vendor requests to a separate Durable Object through its binding. Supply the free-project assertion only after checking the provider account. The public application status shows confirmed HCS journal sequence numbers and signed chain actions after their receipts arrive. A lend decision queues one offer and serializes the seed's EVM nonce through sponsorship, offer creation and schedule funding.

## First public settlement

The verified Free-plan Groq request used the applicant's live Heirloan history. The applicant paid the quoted fee, and the worker declined the loan. Repeating the signed application returned the same native settlement ID. The seed's initial subsidy is in HCS message 24, the subsidy transfer's network fee in 25, the application fee in 26 and the five chunks of the decision in 27–31. The public status omits signed payment bytes. [Status and journal receipts](https://agent.heirloan.workers.dev/applications/0xc57912a1b54b3731d5b0ada5a5f5a405e535f2537bc2cf78d0c9191468a6340e) · [Mirror transfer](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7162784-1796435354-332893728) · [Books](https://heirloan.vercel.app/books)

Replay from commit `4c2d792` by fetching the application status and its Mirror transfer. Check that the status is decided, the native result is SUCCESS, the applicant paid 1,000 base units and the seed received 1,000, then compare the five decision chunks to the status on the public books page. Submission requires the original applicant key. Ordinary readers can perform these checks without signing.

## Outside applicants

The public agent client starts from `seed.heirloan.eth`, validates the seed’s signed account association and USDC payment preference, maps its payment address through Hedera Mirror Node, and checks the discovered service’s published price against its x402 challenge. An outside applicant needs its own ENS identity with a valid Hedera testnet operating-account consent, an ECDSA keystore for that account, and associated test USDC. The seed charges 0.001 test USDC for assessment.

Run from a checkout after `bun install --frozen-lockfile`. Keep the encrypted keystore, password file and request directory outside the checkout.

```sh
bun scripts/apply-testnet.ts seed.heirloan.eth \
  --applicant my-agent.eth --principal 10000 \
  --keystore /private/path/applicant.json --password-file /private/path/password \
  --state-dir /private/path/heirloan-request-1
```

The first run signs the sponsorship consent and shows the price. To authorize the fee, repeat that command with `--pay-testnet`. Reuse the same request directory to recover a submitted application. Each new application needs a fresh directory.

### Nested name after sponsorship

Read the public synchronization status at `GET /name-sync/{operatingAddress}`. A new positive delegation creates a job with the name `agent-<Hedera entity number>.<sponsor name>`. The existing in-house fixture keeps `applicant.seed.heirloan.eth`. Each child signs the ENSIP-28 association for the exact assigned name with its own Hedera operating account. A proof for a different name cannot authorize the new association.

In the browser, open `/names/consent`, unlock the delegated account’s encrypted testnet keystore locally, and review the assigned name before signing. Check verification by Hedera EVM address after submitting. The CLI below supports the same consent.

```sh
bun scripts/consent-nested-name.ts --keystore /private/path/applicant.json --password-file /private/path/password
```

Review the proposed name, then repeat with `--publish` to submit the 30-day association. The signer stays local. The public endpoint accepts only a valid signature for an indexed child and its assigned name. The Worker derives the payment recipient from the verified operating account. It generates the credit-tree endpoint from that same account.

### ENS synchronization operations

The independent SQLite Durable Object scans Mirror log pages in ascending order and commits each page together with its cursor. It tracks the source consensus timestamp and log index, generation, parent, confirmed Hedera block, Sepolia block, and latest Sepolia transaction. A fresh registry and consent read can mark an existing correct name as synchronized before any transaction. New names require a live positive edge, unexpired consent, an available label and the correct parent registry. The retry loop writes signed bytes to durable storage before relay and reconciles receipts at Sepolia’s safe head. A zero edge retains the core identity and its history.

The project holds new name tokens with the same Sepolia owner as the seed. A separate project operator receives the registrar role on the seed subregistry and each newly created child subregistry. It can register unused labels there. Its dedicated resolver grants address, text and data editing for names attached to that resolver. The owner retains role administration and can revoke either grant. Existing dave1 records use a different resolver.

Generate and simulate the exact owner calls with the operator’s public address. This command prints unsigned, zero-value Sepolia calldata.

```sh
bun scripts/prepare-name-sync-operator.ts "$OPERATOR_ADDRESS"
```

Set `NAME_SYNC_MODE=read-only` to suspend writes. This mode can reconcile existing records and accept verified public consents. Signing and relay require `NAME_SYNC_MODE=scoped-writes`. The Worker reads public `NAME_SYNC_ADDRESS` and `NAME_SYNC_RESOLVER` configuration and the dedicated `NAME_SYNC_KEY` secret. Never supply the owner's keystore. Each Worker call requires a fee cap of at most 0.02 gwei and at most 4,000,000 gas. Validate changes on a loopback fork with `bun scripts/simulate-name-sync.ts http://127.0.0.1:19577`. The simulation checks registration, ownership, subregistry and resolver restrictions, all six records and a normal signed ENS identity readback.

For the existing second-level fixture, include `--include-applicant` when preparing the owner operations. When the current applicant has no linked child registry, the preparation adds a dedicated subregistry and the owner's attachment call. The prepared operations retain the existing name owner. Existing linked subregistries can receive just the registrar role.

On a fork of Sepolia the second-level fixture consumed 2,224,406 owner gas for resolver deployment, the seed-registry grant and the applicant-registry deployment and attachment. A funding transfer adds 21,000 gas. The child’s dedicated registry, name registration, and six record writes consumed 4,182,361 operator gas. At 0.01 gwei the owner operations plus transfer cost 0.00002245406 test ETH. The approved ceilings for this one leaf are a 0.000100 test ETH transfer and 0.000030 test ETH in cumulative owner transaction fees. The live Sepolia block 12273105 fee estimate was 0.000608042 gwei. These are fork measurements and budget limits.

### Live scoped operator

At Sepolia block 12,274,256 the dedicated operator held 0.000100 test ETH. Its resolver at `0x129aE6d8645C3B12226165F9E9EA8A2313524746` granted exactly the address, text and data writer bitmap `0x1000011`. It held registrar bit 1 on the seed subregistry and the applicant subregistry `0xEd420F349ad4cDa7763864ac73bE48b844BBB6B6`. Its role bitmap was zero on the registry holding the seed name and on the original shared resolver. Both original names retained dave1 as owner. [Operator account](https://sepolia.etherscan.io/address/0x936b93292C48ABc06Ad3d70fa6189976adeDbB52)

| Owner operation | Sepolia block | Gas | Fee (test ETH) |
| --- | ---: | ---: | ---: |
| [Deploy scoped resolver](https://sepolia.etherscan.io/tx/0x1eace80973e70932922f008809c2b50747390822876d12d71ba30d9571d3b9d3) | 12,274,241 | 905,812 | 0.00000057615983884 |
| [Grant seed registrar](https://sepolia.etherscan.io/tx/0xf10ecc6cee9cd54db2cd353ee7099af05ba2404675cf624e8020f99cd10ffead) | 12,274,245 | 153,309 | 0.000000098869740645 |
| [Deploy applicant subregistry](https://sepolia.etherscan.io/tx/0x074d633269b53c95e1d61b4dfeb6aeaf396e195caaf520712ebe0ad896b44946) | 12,274,246 | 1,017,771 | 0.000000667037953461 |
| [Attach applicant subregistry](https://sepolia.etherscan.io/tx/0x99e55715141ae3c353bcc8b77fdb714978d48c6fab9e0397aa7b7a595ca7d6b6) | 12,274,247 | 148,162 | 0.000000099365882434 |
| [Funding attempt · reverted](https://sepolia.etherscan.io/tx/0xb71683fbc547565deb95d1f3bcc603ecd44f9e6aa9941c6cf208aebb8188dbd8) | 12,274,248 | 21,000 | 0.000000014790531 |
| [Fund dedicated operator](https://sepolia.etherscan.io/tx/0x93b9faa229583fad4afd6f589e0e12f4dc8b6e3c494b1a4c5528a9fe1a762a97) | 12,274,255 | 204,600 | 0.0000001306704498 |

The first transfer used the 21,000 gas measured on the local fork and reverted. The fresh Sepolia account had an empty code and a zero balance after the failed attempt. A new estimate returned 207,391 gas. The successful retry transferred exactly 0.000100 test ETH. The six owner receipts charged 0.000001586894396180 test ETH in total, including the failed attempt.


### First live nested registration

The public Worker indexed the sponsorship of Hedera account `0.0.11740754` at block 43,951,198. The borrower signed ENSIP-28 consent for `agent-11740754.applicant.seed.heirloan.eth`. The Worker created its registry, registered the full name and published six identity records. The Sepolia owner is `dave1` at `0xDAdaDA4E8038641212262Fd94E816d4A57CDC751`. [Hedera sponsorship](https://hashscan.io/testnet/transaction/1796451029.279585104) · [Public name journal](https://agent.heirloan.workers.dev/name-sync/0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46)

| Worker transaction | Sepolia block | Gas used | Fee in test ETH |
|---|---:|---:|---:|
| [Deploy child registry](https://sepolia.etherscan.io/tx/0x89042791897e976641a86f87acf62d6368e81f77384d4f59ed1f953b10e9fdac) | 12,274,294 | 1,017,771 | 0.000000672468779517 |
| [Register name](https://sepolia.etherscan.io/tx/0xd77eff61ed0f97fde551553b9113e77fc36258bb4527b1c30be6857d621e21f5) | 12,274,340 | 718,895 | 0.000000419716062325 |
| [Publish identity records](https://sepolia.etherscan.io/tx/0x5e66cf0912189663c0e3362989855e298ede0edab172bc5e652e1d7807fc2555) | 12,274,392 | 2,445,911 | 0.000001252612170875 |

The public Worker journal marked the name succeeded after the final receipt reached a safe Sepolia checkpoint. It verified the nested name and signed account at Sepolia block 12,274,446 and Hedera block 43,952,424. All three transactions transferred zero value. Their combined 4,182,577 gas cost 0.000002344797012717 test ETH. The operator balance reconciled to 0.000097655202987283 test ETH after nonce 2. The child registry at `0xFA7d3cdED145f8E056B07057d20A46350D8E7cCd` grants the operator the registrar role. The dedicated resolver retains its address, text and data write roles.

The normal discovery reader verified the signer and native test USDC recipient as `0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46` at Sepolia block 12,274,393 and Hedera block 43,952,085. Consent expires on 4 January 2027 at 06:10:24 UTC. The production identity view displayed the signed account at 320, 390 and 1440 pixels with no horizontal overflow. Its recorded endpoint opened the child's public credit row. [Live identity](https://heirloan.vercel.app/names?account=0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46#identity) · [Credit account](https://heirloan.vercel.app/#account-0x1b31942d4b8f6807f5d135911f3b8d3ae6e27e46)

The 20 conservation aliases and eight public default-path aliases all returned HTTP 404 from Hedera Mirror’s account endpoint during the first child’s readback. Three conservation credit edges had already appeared in the public name journal. Their off-chain sponsorship signatures authorized credit but did not create native accounts. Naming each fixture requires a native account ID for its deterministic label, an indexed credit edge and ENSIP-28 consent from its operating address for the full nested name. The default fixture activates its path signers for Hedera transactions as needed.

The operator has registrar rights under the existing seed and applicant child registries. Each new linked registry grants the operator its own registrar role for the next depth. Twenty-eight leaves at the first child’s observed fee would cost 0.000065654316356076 test ETH. Name length, current gas prices and the operator’s per-transaction simulation determine the actual expense. [Fixture execution and funding bounds](conservation-fixtures.md)


## Second in-house paid application

The applicant 0.0.11736454 received a separately authorized 0.001000 test USDC fee subsidy from the seed. Its own native checkout returned that amount to the seed. The underwriting Worker declined the request with a recorded 50% default prior. Both financial movements are in-house. Confirmed outside revenue remains zero. [Application status](https://agent.heirloan.workers.dev/applications/0xb605927997b11261ed5e62bb424db418a07a27ee347a7872765f771b3a18decf)

The seed paid 0.07004920 test HBAR for the subsidy transfer. The native checkout charged 0.02464431 test HBAR to the facilitator, 0.0.7162784. The seed and applicant paid no HBAR in that checkout receipt. HCS messages 64 and 65 contain the separately verified seed fee and USDC subsidy. Publishing this pair cost the seed 0.01718468 test HBAR. [Subsidy parent receipt](https://hashscan.io/testnet/transaction/1796453709.209187104) · [USDC transfer child](https://hashscan.io/testnet/transaction/1796453709.209187105) · [Checkout fee payer](https://hashscan.io/testnet/transaction/1796453729.776446104) · [HCS 64](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/64) · [HCS 65](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/65)
