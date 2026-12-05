# Heirloan demo script

The recording uses the deployed application, locally generated narration and optional English captions. [View the walkthrough](demo/heirloan.mp4)

## Open Apply

**On screen** — Open the application page and point to the resolved seed name. Then open the settled in-house application. Show the advertised fee and its confirmed payment.

**Narration** — “How much can an agent borrow against a sponsor’s word? Start with the lender’s name, seed.heirloan.eth. Heirloan resolves its service and verifies the Hedera account’s signed consent. This applicant paid 0.001000 test USDC to be underwritten. Payment buys a decision. The applicant can still be declined.”

[Apply](https://heirloan.vercel.app/apply) · [Settled application](https://agent.heirloan.workers.dev/applications/0xc57912a1b54b3731d5b0ada5a5f5a405e535f2537bc2cf78d0c9191468a6340e)

## Open the decision in Books

**On screen** — Show the recorded decision, probability, principal and quoted price. Move the price and principal controls, read back the displayed value after price, then restore the recorded inputs.

**Narration** — “Here the model saw a prior repayment and estimated a 50 percent chance of default. The underwriter declined. What could it learn by buying the check? For each possible result it calculates whether lending would pay, then weights those results and subtracts the price. Moving these controls replays the arithmetic. The original decision and payment stay on Hedera.”

[Public books and decision controls](https://heirloan.vercel.app/books)

## Follow a repaid loan

**On screen** — Open the second-level borrower’s history. Show the sponsor, draw and repayment receipts. Open the name register and find the borrower beneath applicant.seed.heirloan.eth.

**Narration** — “This separate, project-controlled borrower drew 0.001000 test USDC and returned 0.001100. Its sponsor earned 0.000020, the treasury earned 0.000040 and the borrower gained 0.000040 in credit. The test project supplied the interest. Each amount can be traced to its own receipt.”

[Borrower history](https://heirloan.vercel.app/history/0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46?day=2026-12-05) · [Name register](https://heirloan.vercel.app/names)

## Replay twenty identities and one default

**On screen** — Run the delegation replay. Point to total credit before and after. Open the loss replay and use its button. Follow the highlighted accounts from borrower to seed, then inspect an account outside the path. Open the native settlement receipt.

**Narration** — “This sponsor split capacity among twenty new identities. Each received 0.000100 test USDC of borrowing capacity. The total stayed at 0.990440. Now watch a different branch. Loan 3 missed its due time. Hedera’s schedule executed the default at block 43,956,029. Eight delegations each shrank by a millionth of a test USDC. The seed absorbed that millionth once. All twenty-two accounts outside the path kept their positions.”

[Conservation replay](https://heirloan.vercel.app/conservation) · [Loss replay](https://heirloan.vercel.app/loss/1796460916.029176208) · [Native callback](https://hashscan.io/testnet/transaction/1796460916.029176208)

## Close on the books

**On screen** — Show the default, its callback expense and the linked HCS outcome. Show the independent-revenue line separately from owner funding. Return to the name register and open a resolved identity.

**Narration** — “The schedule’s payer spent 0.56475468 test HBAR executing that default. The books keep the loss in USDC and the network cost in HBAR. The applications and loans shown here are in-house. Confirmed independent revenue for this run is zero. You can inspect the balances, names and native receipts without a wallet. Heirloan is an unaudited Hedera testnet deployment built with AI assistance on the author’s pre-existing Lattice library.”

[Published default outcome](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11737491/messages/106) · [Books](https://heirloan.vercel.app/books) · [Names](https://heirloan.vercel.app/names)
