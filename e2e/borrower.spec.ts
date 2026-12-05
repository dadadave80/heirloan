import { expect, test, type Page } from "@playwright/test";
import { createPublicClient, erc20Abi, getAddress, http, type Hash } from "viem";
import { hederaTestnet } from "viem/chains";
import { heirloanAbi } from "../web/generated/heirloan";
import { asset, product } from "../web/lib/borrower";

const rpc = process.env.NEXT_PUBLIC_HEIRLOAN_RPC;
if (!rpc || new URL(rpc).hostname !== "127.0.0.1")
  throw Error("Start the local chain with bun run test:e2e.");

const borrower = getAddress(process.env.HEIRLOAN_E2E_BORROWER!);
const offerId = BigInt(process.env.HEIRLOAN_E2E_OFFER!);
const chain = createPublicClient({ chain: hederaTestnet, transport: http(rpc) });
const walletRpc = (method: string, params: unknown[] = []) =>
  fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
    .then((response) => response.json())
    .then(({ result, error }) => {
      if (error) throw Error(error.message);
      return result;
    });
const diamond = { address: product, abi: heirloanAbi } as const;
const token = { address: asset, abi: erc20Abi } as const;
const offer = () =>
  chain.readContract({ ...diamond, functionName: "offerTerms", args: [offerId] });
const loan = (loanId: bigint) =>
  chain.readContract({ ...diamond, functionName: "loan", args: [loanId] });
const balance = () =>
  chain.readContract({ ...token, functionName: "balanceOf", args: [borrower] });
const allowance = () =>
  chain.readContract({ ...token, functionName: "allowance", args: [borrower, product] });

let page: Page;
let loanId: bigint;
let startingState: string;
const button = (name: string | RegExp) =>
  page.getByRole("button", { name });

async function verifyReceipt(expected: string) {
  await expect(page.getByText(expected, { exact: true })).toBeVisible();
  const url = await page.getByRole("link", { name: "View transaction receipt" }).getAttribute("href");
  const hash = url?.split("/").at(-1) as Hash;
  const receipt = await chain.getTransactionReceipt({ hash });
  expect(receipt.status).toBe("success");
  expect(getAddress(receipt.from)).toBe(borrower);
  return hash;
}

test.describe.serial("borrower connects, switches, draws, approves, and repays", () => {
  test.beforeAll(async ({ browser }) => {
    startingState = await walletRpc("evm_snapshot");
    page = await browser.newPage();
    await page.exposeFunction("fixtureWalletRpc", walletRpc);
    await page.addInitScript((borrower) => {
      let accounts: string[] = [];
      let chainId = "0x1";
      const rpc = (window as unknown as {
        fixtureWalletRpc: (method: string, params?: unknown[]) => Promise<unknown>;
      }).fixtureWalletRpc;
      Object.defineProperty(window, "ethereum", {
        value: {
          async request({ method, params }: { method: string; params?: unknown[] }) {
            switch (method) {
              case "eth_accounts":
                return accounts;
              case "eth_requestAccounts": {
                const unlocked = await rpc("eth_accounts") as string[];
                accounts = unlocked.filter((account) => account.toLowerCase() === borrower.toLowerCase());
                return accounts;
              }
              case "eth_chainId":
                return chainId;
              case "wallet_switchEthereumChain": {
                const actual = await rpc("eth_chainId") as string;
                if ((params?.[0] as { chainId?: string })?.chainId !== actual)
                  throw Error("Wallet requested the wrong chain.");
                chainId = actual;
                return null;
              }
              case "eth_sendTransaction":
                if (!accounts.length || chainId !== "0x128")
                  throw Error("Connect to the local wallet on chain 296 before signing.");
                return rpc(method, params);
              default:
                throw Error("Unexpected wallet request " + method);
            }
          },
        },
      });
    }, borrower);
  });

  test.afterAll(async () => {
    try {
      await page?.context().close();
    } finally {
      if (startingState)
        expect(await walletRpc("evm_revert", [startingState])).toBe(true);
    }
  });

  test("connects the borrower account through the offer lookup", async () => {
    const record = await offer();
    expect(getAddress(record.borrower)).toBe(borrower);
    expect(await walletRpc("eth_accounts")).toContain(borrower.toLowerCase());
    await page.goto("/borrow");
    await page.getByLabel("ID").fill(String(offerId));
    await button("View verified terms").click();
    await expect(page.getByRole("heading", { name: "Offer " + offerId })).toBeVisible();
    await expect(button(/^Draw /)).toHaveCount(0);
    await button("Connect borrower wallet").click();
    await expect(button("Switch to Hedera testnet")).toBeVisible();
    await expect(button("Connect borrower wallet")).toHaveCount(0);
  });

  test("switches to chain 296 before enabling the write", async () => {
    expect(await chain.getChainId()).toBe(296);
    await expect(button(/^Draw /)).toHaveCount(0);
    await button("Switch to Hedera testnet").click();
    await expect(button(/^Draw /)).toBeEnabled();
    await expect(button("Switch to Hedera testnet")).toHaveCount(0);
    expect((await offer()).loanId).toBe(0n);
  });

  test("draws the funded offer and receives the exact principal", async () => {
    const [before, cash] = await Promise.all([offer(), balance()]);
    expect(before.loanId).toBe(0n);
    await button(/^Draw /).click();
    const hash = await verifyReceipt("Draw confirmed.");
    const after = await offer();
    loanId = after.loanId;
    expect(loanId).toBeGreaterThan(0n);
    expect((await loan(loanId)).status).toBe(1);
    expect(await balance()).toBe(cash + before.principal);
    await expect(page.getByText(/^Drawn · Verified/)).toBeVisible();
    console.log(`Draw ${hash}: loan ${before.loanId} -> ${loanId}, balance ${cash} -> ${await balance()}`);
  });

  test("approves exactly principal plus premium from the linked loan", async () => {
    await page.getByRole("link", { name: "View loan " + loanId }).click();
    await expect(page.getByRole("heading", { name: "Loan " + loanId })).toBeVisible();
    await button("Connect borrower wallet").click();
    await button("Switch to Hedera testnet").click();
    const before = await allowance();
    const data = await loan(loanId);
    const total = data.principal + data.protocolPremium + data.delegationPremium;
    expect(before).toBe(0n);
    await button(/^Approve exactly /).click();
    const hash = await verifyReceipt("Exact repayment approval confirmed.");
    expect(await allowance()).toBe(total);
    expect((await loan(loanId)).status).toBe(1);
    await expect(button(/^Repay /)).toBeEnabled();
    console.log(`Approve ${hash}: allowance ${before} -> ${total}`);
  });

  test("repays the active loan and consumes the exact allowance", async () => {
    const [cash, due, before] = await Promise.all([balance(), allowance(), loan(loanId)]);
    expect(before.status).toBe(1);
    await button(/^Repay /).click();
    const hash = await verifyReceipt("Repayment confirmed.");
    expect((await loan(loanId)).status).toBe(2);
    expect(await balance()).toBe(cash - due);
    expect(await allowance()).toBe(0n);
    await expect(page.getByText(/^Repaid · Verified/)).toBeVisible();
    await expect(button(/^Repay /)).toHaveCount(0);
    console.log(`Repay ${hash}: loan state 1 -> 2, balance ${cash} -> ${await balance()}`);
  });
});
