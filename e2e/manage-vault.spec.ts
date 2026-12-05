import { expect, test, type Page } from "@playwright/test";
import { createWalletClient, erc20Abi, formatUnits, getAddress, http, parseAbi, type Address, type Hash } from "viem";
import { hederaTestnet } from "viem/chains";
import { heirloanAbi } from "../web/generated/heirloan";
import { asset, product } from "../web/lib/borrower";
import { connectOperator, operatorChain, operatorRpc } from "./operator-wallet";

const vault = { address: product, abi: heirloanAbi } as const;
const token = { address: asset, abi: erc20Abi } as const;
const testToken = { address: asset, abi: parseAbi(["function issue(address,uint256)"]) } as const;
const wallet = createWalletClient({
  chain: hederaTestnet,
  transport: http(process.env.NEXT_PUBLIC_HEIRLOAN_RPC),
});
const shares = (address: Address) => operatorChain.readContract({ ...vault, functionName: "balanceOf", args: [address] });
const cash = (address: Address) => operatorChain.readContract({ ...token, functionName: "balanceOf", args: [address] });
const usdcAllowance = (address: Address) => operatorChain.readContract({ ...token, functionName: "allowance", args: [address, product] });
const shareAllowance = (owner: Address, spender: Address) => operatorChain.readContract({ ...vault, functionName: "allowance", args: [owner, spender] });
const claimable = (address: Address) => operatorChain.readContract({ ...vault, functionName: "claimable", args: [address] });

async function mined(hash: Hash) {
  expect((await operatorChain.waitForTransactionReceipt({ hash })).status).toBe("success");
}

async function openVault(page: Page, address: Address) {
  await connectOperator(page, address);
  await page.goto("/manage?tab=vault");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Vault action", exact: true })).toBeEnabled();
}

async function action(page: Page, name: string) {
  await page.getByRole("combobox", { name: "Vault action", exact: true }).selectOption({ label: name });
}

const balances = (page: Page) => page.getByRole("region", { name: "Seed vault" });

async function verifiesReceipt(page: Page, label: string, from: Address) {
  const link = page.getByRole("link", { name: label + " receipt", exact: true }).first();
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  const receipt = await operatorChain.getTransactionReceipt({ hash: href!.split("/").at(-1) as Hash });
  expect(receipt.status).toBe("success");
  expect(getAddress(receipt.from)).toBe(from);
}

let startingState: string;
let seed: Address;
let borrower: Address;
let receiver: Address;

test.beforeEach(async () => {
  startingState = await operatorRpc("evm_snapshot") as string;
  const accounts = await operatorRpc("eth_accounts") as string[];
  seed = getAddress(accounts[0]!);
  borrower = getAddress(accounts[1]!);
  receiver = getAddress(accounts[2]!);
});

test.afterEach(async () => {
  expect(await operatorRpc("evm_revert", [startingState])).toBe(true);
});

test("approves exact USDC, deposits, and mints shares for an eligible seed", async ({ page }) => {
  await mined(await wallet.writeContract({ ...testToken, account: borrower, functionName: "issue", args: [borrower, 5_000n] }));
  const openingShares = await shares(seed);
  const openingCash = await cash(borrower);
  expect(await usdcAllowance(borrower)).toBe(0n);
  await openVault(page, borrower);
  await page.getByLabel("Amount (test USDC)", { exact: true }).fill("0.002");
  await expect(page.getByText("The receiver is not enabled for vault deposits.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Deposit test USDC", exact: true })).toBeDisabled();
  await page.getByLabel("Receiver address (optional)", { exact: true }).fill(seed);
  await page.getByRole("button", { name: "Approve exact test USDC", exact: true }).click();
  await expect.poll(() => usdcAllowance(borrower)).toBe(2_000n);
  expect(await shares(seed)).toBe(openingShares);
  await page.getByRole("button", { name: "Deposit test USDC", exact: true }).click();
  await expect.poll(() => shares(seed)).toBe(openingShares + 2_000n);
  expect(await cash(borrower)).toBe(openingCash - 2_000n);
  expect(await usdcAllowance(borrower)).toBe(0n);
  await verifiesReceipt(page, "Deposit test USDC", borrower);

  await action(page, "Mint shares");
  await page.getByLabel("Receiver address (optional)", { exact: true }).fill(seed);
  await page.getByLabel("Amount (shares)", { exact: true }).fill("0.001");
  await page.getByRole("button", { name: "Approve exact test USDC", exact: true }).click();
  await expect.poll(() => usdcAllowance(borrower)).toBe(1_000n);
  await page.getByRole("button", { name: "Mint shares", exact: true }).click();
  await expect.poll(() => shares(seed)).toBe(openingShares + 3_000n);
  expect(await cash(borrower)).toBe(openingCash - 3_000n);
  expect(await usdcAllowance(borrower)).toBe(0n);
  await verifiesReceipt(page, "Mint shares", borrower);
  await expect(balances(page).getByText(formatUnits(openingShares + 3_000n, 6) + " shares", { exact: true })).toBeVisible();
});

test("approves shares, then an authorized operator withdraws and redeems to another receiver", async ({ page, context }) => {
  const openingShares = await shares(seed);
  const openingCash = await cash(receiver);
  expect(await shareAllowance(seed, borrower)).toBe(0n);
  await openVault(page, seed);
  await action(page, "Approve shares");
  await page.getByLabel("Share spender address", { exact: true }).fill(borrower);
  await page.getByLabel("Amount (shares)", { exact: true }).fill("0.003");
  await page.getByRole("button", { name: "Approve shares", exact: true }).click();
  await expect.poll(() => shareAllowance(seed, borrower)).toBe(3_000n);
  expect(await shares(seed)).toBe(openingShares);

  const operator = await context.newPage();
  await openVault(operator, borrower);
  await action(operator, "Withdraw test USDC");
  await operator.getByLabel("Share owner address (optional)", { exact: true }).fill(seed);
  await operator.getByLabel("Receiver address (optional)", { exact: true }).fill(receiver);
  await operator.getByLabel("Amount (test USDC)", { exact: true }).fill("0.004");
  await expect(operator.getByText("The share owner must approve this wallet for the requested amount.")).toBeVisible();
  await expect(operator.getByRole("button", { name: "Withdraw test USDC", exact: true })).toBeDisabled();
  await operator.getByLabel("Amount (test USDC)", { exact: true }).fill("0.002");
  await operator.getByRole("button", { name: "Withdraw test USDC", exact: true }).click();
  await expect.poll(() => cash(receiver)).toBe(openingCash + 2_000n);
  expect(await shares(seed)).toBe(openingShares - 2_000n);
  expect(await shareAllowance(seed, borrower)).toBe(1_000n);
  await verifiesReceipt(operator, "Withdraw test USDC", borrower);

  await action(operator, "Redeem shares");
  await operator.getByLabel("Share owner address (optional)", { exact: true }).fill(seed);
  await operator.getByLabel("Receiver address (optional)", { exact: true }).fill(receiver);
  await operator.getByLabel("Amount (shares)", { exact: true }).fill("0.001");
  await operator.getByRole("button", { name: "Redeem shares", exact: true }).click();
  await expect.poll(() => cash(receiver)).toBe(openingCash + 3_000n);
  expect(await shares(seed)).toBe(openingShares - 3_000n);
  expect(await shareAllowance(seed, borrower)).toBe(0n);
  await verifiesReceipt(operator, "Redeem shares", borrower);
  await expect(balances(operator).getByText(formatUnits(openingShares - 3_000n, 6) + " shares", { exact: true })).toBeVisible();
});

test("claims premiums earned through repayment and refreshes the claim balance", async ({ page }) => {
  const offerId = BigInt(process.env.HEIRLOAN_E2E_OFFER!);
  const offer = await operatorChain.readContract({ ...vault, functionName: "offerTerms", args: [offerId] });
  await mined(await wallet.writeContract({ ...vault, account: borrower, functionName: "borrow", args: [offerId, offer.interest] }));
  const drawn = await operatorChain.readContract({ ...vault, functionName: "offerTerms", args: [offerId] });
  await mined(await wallet.writeContract({ ...token, account: borrower, functionName: "approve", args: [product, offer.principal + offer.interest] }));
  await mined(await wallet.writeContract({ ...vault, account: borrower, functionName: "repay", args: [drawn.loanId] }));
  const premium = await claimable(seed);
  const openingCash = await cash(receiver);
  expect(premium).toBe(60n);
  await openVault(page, seed);
  await action(page, "Claim premiums");
  await page.getByLabel("Receiver address (optional)", { exact: true }).fill(receiver);
  await expect(balances(page).getByText("0.00006 test USDC", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Claim premiums", exact: true }).click();
  await expect.poll(() => claimable(seed)).toBe(0n);
  expect(await cash(receiver)).toBe(openingCash + premium);
  await verifiesReceipt(page, "Claim premiums", seed);
  await expect(balances(page).getByText("0 test USDC", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Claim premiums", exact: true })).toBeDisabled();
});
