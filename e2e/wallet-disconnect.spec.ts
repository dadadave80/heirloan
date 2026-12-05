import { expect, test, type Page } from "@playwright/test";
import { getAddress, type Address } from "viem";
import { heirloanAbi } from "../web/generated/heirloan";
import { product } from "../web/lib/borrower";
import { operatorChain, operatorRpc } from "./operator-wallet";

async function authorizedWallet(page: Page, address: Address) {
  let sends = 0;
  await page.exposeFunction("sendAuthorizedTransaction", (params: unknown[]) => {
    sends++;
    return operatorRpc("eth_sendTransaction", params);
  });
  await page.addInitScript((account) => {
    const events = new EventTarget();
    let reject = false;
    const send = (window as unknown as {
      sendAuthorizedTransaction: (params: unknown[]) => Promise<unknown>;
    }).sendAuthorizedTransaction;
    window.addEventListener("test-wallet-account", () => events.dispatchEvent(new Event("accountsChanged")));
    window.addEventListener("test-wallet-reject", () => { reject = true; });
    Object.defineProperty(window, "ethereum", {
      value: {
        on: events.addEventListener.bind(events),
        removeListener: events.removeEventListener.bind(events),
        async request({ method, params }: { method: string; params?: unknown[] }) {
          switch (method) {
            case "eth_accounts": return [account];
            case "eth_requestAccounts":
              if (reject) {
                reject = false;
                throw Error("Wallet connection rejected.");
              }
              return [account];
            case "eth_chainId": return "0x128";
            case "eth_sendTransaction": return send(params!);
            default: throw Error("Unexpected wallet method " + method);
          }
        },
      },
    });
  }, address);
  return () => sends;
}

test("disconnects the app across tabs and keeps tracking a submitted draw", async ({ page, context }) => {
  const snapshot = await operatorRpc<string>("evm_snapshot");
  try {
    const account = getAddress(process.env.HEIRLOAN_E2E_BORROWER!);
    const offerId = BigInt(process.env.HEIRLOAN_E2E_OFFER!);
    const offer = () => operatorChain.readContract({
      address: product, abi: heirloanAbi, functionName: "offerTerms", args: [offerId],
    });
    expect((await offer()).loanId).toBe(0n);

    const borrow = await context.newPage();
    const sends = await authorizedWallet(borrow, account);
    await authorizedWallet(page, account);
    await page.goto("/manage?tab=vault");
    await expect(page.getByText(account, { exact: true })).toBeVisible();
    await borrow.goto("/borrow/offer/" + offerId);
    const draw = borrow.getByRole("button", { name: /^Draw / });
    await expect(draw).toBeEnabled();

    await page.getByRole("button", { name: "Disconnect wallet" }).click();
    await expect(page.getByText("Wallet disconnected", { exact: true })).toBeVisible();
    await expect(page.getByText(account, { exact: true })).toHaveCount(0);
    await expect(draw).toHaveCount(0);
    await borrow.reload();
    await borrow.evaluate(() => window.dispatchEvent(new Event("test-wallet-account")));
    const connect = borrow.getByRole("button", { name: "Connect borrower wallet" });
    await expect(connect).toBeEnabled();
    await expect(draw).toHaveCount(0);

    await borrow.evaluate(() => window.dispatchEvent(new Event("test-wallet-reject")));
    await connect.click();
    await expect(borrow.getByText("Wallet connection rejected.", { exact: true })).toBeVisible();
    await expect(draw).toHaveCount(0);
    expect(sends()).toBe(0);
    expect((await offer()).loanId).toBe(0n);

    await connect.click();
    await expect(draw).toBeEnabled();
    let holdReceipt = true;
    const rpcOrigin = new URL(process.env.NEXT_PUBLIC_HEIRLOAN_RPC!).origin;
    await borrow.route((url) => url.origin === rpcOrigin, async (route) => {
      if (holdReceipt && route.request().method() === "POST") {
        const { method, id } = route.request().postDataJSON();
        if (method === "eth_getTransactionReceipt") {
          await route.fulfill({
            headers: { "access-control-allow-origin": "*" },
            json: { jsonrpc: "2.0", id, result: null },
          });
          return;
        }
      }
      await route.continue();
    });
    await draw.click();
    await expect(borrow.getByText(/Waiting for the transaction receipt/)).toBeVisible();
    await borrow.getByRole("button", { name: "Disconnect wallet" }).click();
    await expect(draw).toHaveCount(0);
    await borrow.reload();
    await expect(borrow.getByText(/Waiting for the transaction receipt/)).toBeVisible();
    holdReceipt = false;
    await operatorRpc("evm_mine");
    await expect(borrow.getByText("Draw confirmed.", { exact: true })).toBeVisible({ timeout: 15_000 });
    expect((await offer()).loanId).toBeGreaterThan(0n);
    expect(sends()).toBe(1);
    await expect(page.getByText("Wallet disconnected", { exact: true })).toBeVisible();
  } finally {
    expect(await operatorRpc<boolean>("evm_revert", [snapshot])).toBe(true);
  }
});
