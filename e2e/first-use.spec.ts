import { expect, test } from "@playwright/test";
import { createWalletClient, getAddress, http, zeroAddress, type Address } from "viem";
import { hederaTestnet } from "viem/chains";
import { heirloanAbi } from "../web/generated/heirloan";
import { product } from "../web/lib/borrower";
import { connectOperator, operatorChain, operatorRpc } from "./operator-wallet";

const diamond = { address: product, abi: heirloanAbi } as const;
const creditAccount = (account: Address) =>
  operatorChain.readContract({ ...diamond, functionName: "account", args: [account] });

test("a new wallet with no active loan can enter the real credit application", async ({ page }) => {
  const accounts = await operatorRpc<Address[]>("eth_accounts");
  const unused = getAddress(accounts[accounts.length - 1]!);
  expect(await creditAccount(unused)).toMatchObject({
    activeLoan: 0n, debt: 0n, limit: 0n, parent: zeroAddress,
  });

  await connectOperator(page, unused);
  await page.goto("/borrow");
  const next = page.getByRole("link", { name: "Apply for credit" });
  await expect(next).toHaveAttribute("href", "/apply");
  const request = page.waitForRequest((request) =>
    request.method() === "POST" && request.postDataJSON()?.method === "eth_call" &&
    request.postData()?.toLowerCase().includes(unused.slice(2).toLowerCase()) === true,
  );
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await request;
  await expect(page.getByText("No active loan for this wallet.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage loan" })).toHaveCount(0);
  await expect(await creditAccount(unused)).toMatchObject({ activeLoan: 0n, limit: 0n });
  await next.click();
  await expect(page).toHaveURL(/\/apply$/);
  await expect(page.getByRole("heading", { name: "Apply for credit" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign consent and review fee" })).toBeVisible();
  await expect(page.getByLabel("Encrypted testnet keystore")).toBeVisible();
});

test("an active borrower can find their loan without knowing its ID", async ({ page }) => {
  const snapshot = await operatorRpc<string>("evm_snapshot");
  try {
    const borrower = getAddress(process.env.HEIRLOAN_E2E_BORROWER!);
    const offerId = BigInt(process.env.HEIRLOAN_E2E_OFFER!);
    const offer = await operatorChain.readContract({ ...diamond, functionName: "offerTerms", args: [offerId] });
    expect((await creditAccount(borrower)).activeLoan).toBe(0n);
    const wallet = createWalletClient({
      account: borrower, chain: hederaTestnet, transport: http(process.env.NEXT_PUBLIC_HEIRLOAN_RPC),
    });
    const opened = await wallet.writeContract({ ...diamond, functionName: "borrow", args: [offerId, offer.interest] });
    expect((await operatorChain.waitForTransactionReceipt({ hash: opened })).status).toBe("success");
    const { activeLoan } = await creditAccount(borrower);
    expect(activeLoan).toBeGreaterThan(0n);

    await connectOperator(page, borrower);
    await page.goto("/borrow");
    await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
    const target = page.getByRole("link", { name: "Manage loan " + activeLoan });
    await expect(target).toHaveAttribute("href", "/borrow/loan/" + activeLoan);
    await expect(page.getByRole("link", { name: "Apply for credit" })).toHaveCount(0);
    await target.click();
    await expect(page.getByRole("heading", { name: "Loan " + activeLoan })).toBeVisible();
  } finally {
    expect(await operatorRpc("evm_revert", [snapshot])).toBe(true);
  }
});
