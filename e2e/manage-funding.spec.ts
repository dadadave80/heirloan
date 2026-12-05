import { expect, test, type Page } from "@playwright/test";
import { createWalletClient, erc20Abi, getAddress, http, keccak256, stringToHex, zeroAddress, type Address, type Hash } from "viem";
import { hederaTestnet } from "viem/chains";
import { heirloanAbi, loanPayerAbi } from "../web/generated/heirloan";
import { asset, product } from "../web/lib/borrower";
import { connectOperator, operatorChain, operatorRpc } from "./operator-wallet";

const diamond = { address: product, abi: heirloanAbi } as const;
const token = { address: asset, abi: erc20Abi } as const;
const offer = (id: bigint) =>
  operatorChain.readContract({ ...diamond, functionName: "offerTerms", args: [id] });
const hbar = (address: Address) => operatorChain.getBalance({ address });
const wallet = (account: Address) => createWalletClient({
  account,
  chain: hederaTestnet,
  transport: http(process.env.NEXT_PUBLIC_HEIRLOAN_RPC),
});

let snapshot: string;
let admin: Address;
let borrower: Address;
let outsider: Address;
let receiver: Address;

test.beforeEach(async () => {
  snapshot = await operatorRpc<string>("evm_snapshot");
  const accounts = (await operatorRpc<Address[]>("eth_accounts")).map((address) => getAddress(address));
  [admin, borrower, outsider, receiver] = [accounts[0]!, accounts[1]!, accounts[2]!, accounts[3]!];
});

test.afterEach(async () => {
  expect(await operatorRpc("evm_revert", [snapshot])).toBe(true);
});

async function mined(hash: Hash) {
  const receipt = await operatorChain.waitForTransactionReceipt({ hash });
  expect(receipt.status).toBe("success");
  return receipt;
}

async function openRecord(page: Page, signer: Address, kind: "offer" | "loan", id: bigint) {
  await connectOperator(page, signer);
  await page.goto("/manage?tab=funding");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  const network = page.getByRole("button", { name: "Switch to Hedera testnet" });
  if (await network.isVisible()) await network.click();
  await page.getByLabel("Record type").selectOption(kind);
  await page.getByLabel(kind === "offer" ? "Offer ID" : "Loan ID").fill(String(id));
  await page.getByRole("button", { name: "Load record" }).click();
}

async function advanceTo(timestamp: bigint) {
  await operatorRpc("evm_setNextBlockTimestamp", [Number(timestamp)]);
  await operatorRpc("evm_mine");
}

async function confirmBrowserReceipt(page: Page, label: string, caller: Address, target: Address) {
  const link = page.getByRole("link", { name: label });
  await expect(link).toHaveAttribute("href", /^https:\/\/hashscan\.io\/testnet\/transaction\/0x[0-9a-f]{64}$/);
  const hash = (await link.getAttribute("href"))!.split("/").at(-1) as Hash;
  const receipt = await operatorChain.getTransactionReceipt({ hash });
  expect(receipt.status).toBe("success");
  expect(getAddress(receipt.from)).toBe(caller);
  expect(getAddress(receipt.to!)).toBe(target);
  return hash;
}

test("funds an offer for the exact reserve and refunds the unused funding after expiry", async ({ page }) => {
  const offerId = 2n;
  const expiry = (await operatorChain.getBlock()).timestamp + 3600n;
  const seller = wallet(admin);
  await mined(await seller.writeContract({
    ...diamond,
    functionName: "offer",
    args: [borrower, 1000n, 7200n, 100n, expiry, keccak256(stringToHex("manage funding"))],
  }));
  const before = await offer(offerId);
  expect(before.funder).toBe(zeroAddress);
  expect(before.config.reserve).toBeGreaterThan(0n);
  const baseline = await hbar(product);
  await openRecord(page, outsider, "offer", offerId);
  await page.getByRole("button", { name: "Fund schedule" }).click();
  await expect.poll(async () => (await offer(offerId)).funder).toBe(outsider);
  expect(await hbar(product)).toBe(baseline + before.config.reserve);
  await expect(page.getByText("Funded and available for the borrower to draw", { exact: true })).toBeVisible();
  const fundingHash = await confirmBrowserReceipt(page, "Schedule funding receipt", outsider, product);
  expect((await operatorChain.getTransaction({ hash: fundingHash })).value).toBe(before.config.reserve);

  await advanceTo(expiry + 1n);
  await page.getByRole("button", { name: "Load record" }).click();
  const initialReceiver = await hbar(receiver);
  await page.getByLabel("Refund receiver").fill(receiver);
  await page.getByRole("button", { name: "Refund unused funding" }).click();
  await expect.poll(async () => (await offer(offerId)).funder).toBe(zeroAddress);
  expect(await hbar(product)).toBe(baseline);
  expect(await hbar(receiver)).toBe(initialReceiver + before.config.reserve);
  await expect(page.getByText("Expired with no funding held", { exact: true })).toBeVisible();
  await confirmBrowserReceipt(page, "Unused funding refund receipt", outsider, product);
});

test("only the original funder can withdraw a released drawn-loan surplus", async ({ page }) => {
  const exampleId = BigInt(process.env.HEIRLOAN_E2E_OFFER!);
  const terms = await offer(exampleId);
  const signer = wallet(borrower);
  await mined(await signer.writeContract({ ...diamond, functionName: "borrow", args: [exampleId, terms.interest] }));
  const { loanId } = await offer(exampleId);
  const loan = await operatorChain.readContract({ ...diamond, functionName: "loan", args: [loanId] });
  const payer = { address: loan.payer, abi: loanPayerAbi } as const;
  await mined(await signer.writeContract({
    ...token, functionName: "approve", args: [product, terms.principal + terms.interest],
  }));
  await mined(await signer.writeContract({ ...diamond, functionName: "repay", args: [loanId] }));
  const expiry = await operatorChain.readContract({ ...payer, functionName: "expiry" });
  await advanceTo(expiry + 1n);
  const balance = await hbar(loan.payer);
  expect(balance).toBe(terms.config.reserve);
  expect(await operatorChain.readContract({ ...payer, functionName: "released" })).toBe(false);

  await openRecord(page, admin, "loan", loanId);
  const withdraw = page.getByRole("button", { name: "Withdraw schedule refund" });
  await expect(withdraw).toBeDisabled();

  await mined(await wallet(admin).writeContract({
    ...diamond,
    functionName: "confirmTerminalReceipt",
    args: [loanId, keccak256(stringToHex("fixture-confirmed native schedule"))],
  }));
  expect(await operatorChain.readContract({ ...payer, functionName: "released" })).toBe(true);
  const unauthorized = await page.context().newPage();
  await openRecord(unauthorized, outsider, "loan", loanId);
  await expect(unauthorized.getByRole("button", { name: "Withdraw schedule refund" })).toBeDisabled();
  await expect(unauthorized.getByText("Connect the original funder to withdraw this balance.")).toBeVisible();
  await unauthorized.close();

  await page.getByRole("button", { name: "Load record" }).click();
  const initialReceiver = await hbar(receiver);
  await page.getByLabel("Refund receiver").fill(receiver);
  await withdraw.click();
  await expect.poll(() => hbar(loan.payer)).toBe(0n);
  expect(await hbar(receiver)).toBe(initialReceiver + balance);
  await expect(page.getByText("Released with no balance remaining", { exact: true })).toBeVisible();
  await confirmBrowserReceipt(page, "Schedule refund receipt", admin, loan.payer);
});
