import { expect, test, type Page } from "@playwright/test";
import { createWalletClient, getAddress, http, keccak256, stringToHex, zeroHash, type Address, type Hash } from "viem";
import { hederaTestnet } from "viem/chains";
import { heirloanAbi } from "../web/generated/heirloan";
import { product } from "../web/lib/borrower";
import { connectOperator, operatorChain, operatorRpc } from "./operator-wallet";

const diamond = { address: product, abi: heirloanAbi } as const;
const role = keccak256(stringToHex("HEIRLOAN_BROWSER_AUDITOR"));
const limitState = () => operatorChain.readContract({ ...diamond, functionName: "limits" });
const scheduleState = () => operatorChain.readContract({ ...diamond, functionName: "scheduleConfig" });
const maxDeposit = (address: Address) => operatorChain.readContract({ ...diamond, functionName: "maxDeposit", args: [address] });
const hasRole = (id: Hash, address: Address) => operatorChain.readContract({ ...diamond, functionName: "hasRole", args: [id, address] });
const wallet = (account: Address) => createWalletClient({ account, chain: hederaTestnet, transport: http(process.env.NEXT_PUBLIC_HEIRLOAN_RPC) });

let snapshot: string;
let admin: Address;
let borrower: Address;
let member: Address;

test.beforeEach(async () => {
  snapshot = await operatorRpc("evm_snapshot") as string;
  [admin, borrower, member] = (await operatorRpc("eth_accounts") as string[]).slice(0, 3).map((address) => getAddress(address)) as [Address, Address, Address];
});

test.afterEach(async () => {
  expect(await operatorRpc("evm_revert", [snapshot])).toBe(true);
});

async function open(page: Page, section: "policy" | "roles", account: Address) {
  await connectOperator(page, account);
  await page.goto("/manage?tab=admin&section=" + section);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await expect(page.getByText("Connected wallet", { exact: true })).toBeVisible();
}

const operation = (page: Page, label: "Policy action" | "Role action") => page.getByRole("combobox", { name: label, exact: true });
const submit = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

async function receipt(page: Page, label: string, signer = admin) {
  const link = page.getByRole("link", { name: label + " receipt", exact: true }).first();
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  const transaction = await operatorChain.getTransactionReceipt({ hash: href!.split("/").at(-1) as Hash });
  expect(transaction.status).toBe("success");
  expect(getAddress(transaction.from)).toBe(signer);
  expect(getAddress(transaction.to!)).toBe(product);
}

async function mined(hash: Hash) {
  expect((await operatorChain.waitForTransactionReceipt({ hash })).status).toBe("success");
}

test("changes credit limits, schedule terms, premium treasury and seed eligibility from the admin wallet", async ({ page, context }) => {
  await open(page, "policy", admin);
  const previous = await limitState();
  await page.getByLabel("Per-child cap (test USDC)", { exact: true }).fill("0.09");
  await page.getByLabel("Daily cap (test USDC)", { exact: true }).fill("0.08");
  await page.getByLabel("Loss threshold (test USDC)", { exact: true }).fill("0.02");
  await page.getByLabel("Loss window (seconds)", { exact: true }).fill("1100");
  await submit(page, "Configure limits");
  await receipt(page, "Configure limits");
  const limits = await limitState();
  expect(limits).not.toEqual(previous);
  expect(limits).toEqual({ edgeCap: 90_000n, dailyCap: 80_000n, lossThreshold: 20_000n, window: 1100n, paused: false });
  await expect(page.getByText("0.09 test USDC", { exact: true })).toBeVisible();

  await operation(page, "Policy action").selectOption("schedule");
  const [previousSchedule, originalTreasury] = await scheduleState();
  await page.getByLabel("Schedule margin (seconds)", { exact: true }).fill("25");
  await page.getByLabel("Schedule gas limit", { exact: true }).fill("910000");
  await page.getByLabel("Schedule reserve (tinybars)", { exact: true }).fill("210000000");
  await submit(page, "Configure schedule");
  await receipt(page, "Configure schedule");
  const [config] = await scheduleState();
  expect(config).not.toEqual(previousSchedule);
  expect(config).toEqual({ margin: 25n, gasLimit: 910_000n, reserve: 210_000_000n });

  await operation(page, "Policy action").selectOption("treasury");
  await page.getByLabel("Premium treasury address", { exact: true }).fill(member);
  await submit(page, "Set premium treasury");
  await receipt(page, "Set premium treasury");
  expect(originalTreasury).not.toBe(member);
  expect((await scheduleState())[1]).toBe(member);

  await operation(page, "Policy action").selectOption("seed");
  await page.getByLabel("Seed address", { exact: true }).fill(member);
  expect(await maxDeposit(member)).toBe(0n);
  await submit(page, "Set seed eligibility");
  await receipt(page, "Set seed eligibility");
  expect(await maxDeposit(member)).toBeGreaterThan(0n);
  await page.getByLabel("Allow deposits to this seed", { exact: true }).uncheck();
  await submit(page, "Set seed eligibility");
  await expect.poll(() => maxDeposit(member)).toBe(0n);

  const unauthorized = await context.newPage();
  await open(unauthorized, "policy", borrower);
  await expect(unauthorized.getByText("This wallet does not hold the default admin role.")).toBeVisible();
  await expect(unauthorized.getByRole("button", { name: "Configure limits", exact: true })).toBeDisabled();
  await unauthorized.close();
});

test("resets a tripped breaker only after the loss window elapses", async ({ page }) => {
  await mined(await wallet(admin).writeContract({
    ...diamond, functionName: "configureLimits", args: [100_000n, 100_000n, 8_000n, 120n],
  }));
  const offerId = 1n;
  const offer = await operatorChain.readContract({ ...diamond, functionName: "offerTerms", args: [offerId] });
  await mined(await wallet(borrower).writeContract({ ...diamond, functionName: "borrow", args: [offerId, offer.interest] }));
  const { loanId } = await operatorChain.readContract({ ...diamond, functionName: "offerTerms", args: [offerId] });
  const loan = await operatorChain.readContract({ ...diamond, functionName: "loan", args: [loanId] });
  await operatorRpc("evm_setNextBlockTimestamp", [Number(loan.due)]);
  await operatorRpc("evm_mine", []);
  await mined(await wallet(borrower).writeContract({ ...diamond, functionName: "finalize", args: [loanId] }));
  const loss = (await operatorChain.getBlock()).timestamp;
  expect((await limitState()).paused).toBe(true);

  await open(page, "policy", admin);
  await operation(page, "Policy action").selectOption("reset");
  await expect(page.getByText("The loss window has not elapsed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset breaker", exact: true })).toBeDisabled();

  await operatorRpc("evm_setNextBlockTimestamp", [Number(loss + 120n)]);
  await operatorRpc("evm_mine", []);
  await submit(page, "Refresh policy");
  await submit(page, "Reset breaker");
  await receipt(page, "Reset breaker");
  expect((await limitState()).paused).toBe(false);
  await expect(page.getByText("Open", { exact: true })).toBeVisible();
});

test("grants and revokes from the actual role admin, and lets a role holder renounce", async ({ page, context }) => {
  expect(await hasRole(role, member)).toBe(false);
  expect(await operatorChain.readContract({ ...diamond, functionName: "getRoleAdmin", args: [role] })).toBe(zeroHash);
  await open(page, "roles", admin);
  await page.getByLabel("Role ID", { exact: true }).fill(role);
  await page.getByLabel("Role account", { exact: true }).fill(member);
  await submit(page, "Grant role");
  await receipt(page, "Grant role");
  expect(await hasRole(role, member)).toBe(true);
  await expect(page.getByText("Role held", { exact: true })).toBeVisible();

  await operation(page, "Role action").selectOption("revoke");
  await submit(page, "Revoke role");
  await receipt(page, "Revoke role");
  expect(await hasRole(role, member)).toBe(false);

  await operation(page, "Role action").selectOption("grant");
  await submit(page, "Grant role");
  await expect.poll(() => hasRole(role, member)).toBe(true);

  const holder = await context.newPage();
  await open(holder, "roles", member);
  await holder.getByLabel("Role ID", { exact: true }).fill(role);
  await holder.getByLabel("Role account", { exact: true }).fill(borrower);
  await expect(holder.getByText("This wallet does not hold the administrator role for this role.")).toBeVisible();
  await expect(holder.getByRole("button", { name: "Grant role", exact: true })).toBeDisabled();
  await operation(holder, "Role action").selectOption("renounce");
  await holder.getByLabel("Confirm role removal", { exact: true }).check();
  await submit(holder, "Renounce role");
  await receipt(holder, "Renounce role", member);
  expect(await hasRole(role, member)).toBe(false);
  expect(await hasRole(zeroHash, admin)).toBe(true);
  await holder.close();
});
