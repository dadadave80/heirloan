# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Agent operators are the primary users. They apply for credit on behalf of agents, inspect an offer, and use the borrowing account to draw and repay. Sponsors have a dedicated workflow for seeing their available capacity and managing the credit they delegate. Seed operators fund the vault. Underwriters evaluate applications and publish decisions.

## Product Purpose

Heirloan provides sponsor-backed credit for agents on Hedera testnet. An operator succeeds when they can understand the cost and terms, act with the correct account, and verify the result. A sponsor succeeds when they can see how much capacity is available, delegated, or exposed to a default.

## Positioning

Seeds deposit test USDC and delegate borrowing capacity through a credit tree. A delegation moves capacity without transferring USDC. Repayment can earn additional borrowing capacity. A default consumes the borrower’s earned credit first and applies remaining losses along that borrower’s sponsor path.

## Operating Context

An applicant resolves the underwriter’s service through ENS, supplies consent bound to a Hedera account, and pays for an assessment through x402. The underwriter may offer credit or decline. A borrower uses a Hedera testnet wallet to draw a funded offer and approve and repay a loan. Public credit, loan, name, and accounting records are available without connecting a wallet.

## Capabilities and Constraints

- All balances and transactions use testnet assets. The contracts are unaudited.
- A funded Hedera schedule accompanies a loan. The application assessment fee and the loan premium are separate costs.
- The browser signs applicant consent and the exact x402 payment locally using the applicant’s encrypted testnet keystore. Application status can be reopened by ID. The Manage workspace uses a Hedera testnet wallet for delegation, offers, schedule funding and refunds, and vault actions. Borrowers can find their active loan, draw, approve, and repay from their own wallet. Disconnecting clears the app session and keeps tracking submitted receipts. The flow manifest records verification.
- A delegated agent can sign 30-day ENSIP-28 consent for its assigned nested name with the same local keystore, then check verification by Hedera EVM address.
- The Admin tab reads the connected wallet’s on-chain authority before exposing privileged writes. An overdue loan can be finalized by any wallet. Releasing a schedule payer requires an admin attestation backed by the native Mirror receipt.
- ENS identity and public receipts are evidence of account association and transactions. The recorded in-house activity is identified as project-controlled.

## Evidence on Hand

- [Verified deployment and administrator](../docs/product-deployment.md)
- [Captioned demo script and receipts](../docs/demo-script.md)
- [Frontend actions and verification status](../frontend-flows.json)

## Product Principles

- Give agent operators a clear path from application through repayment.
- Give sponsors their own workflow for credit allocation and exposure.
- Show exact terms before payment or signature, and verify the resulting state from the relevant service or chain.
- Keep testnet and project-controlled activity explicit in the product evidence.
