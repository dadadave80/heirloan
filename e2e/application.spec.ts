import { expect, test, type Page, type Route } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentRequiredHeader,
} from "@x402/core/http";
import { encryptKeystoreJsonSync } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import { applicationWallet } from "./application-wallet";

const fixtureUrl = process.env.HEIRLOAN_APPLICATION_FIXTURE_URL;
if (!fixtureUrl || new URL(fixtureUrl).hostname !== "127.0.0.1")
  throw Error("Start the application fixture with bun run test:e2e.");

const address = privateKeyToAccount(applicationWallet.privateKey).address;
const encrypted = encryptKeystoreJsonSync(
  { address, privateKey: applicationWallet.privateKey },
  applicationWallet.password,
  { scrypt: { N: 1024 } },
);
const applicationRequest = (request: { url(): string; method(): string }) =>
  new URL(request.url()).pathname === "/api/application" && request.method() === "POST";
const evidence = async (id: string) => {
  const response = await fetch(fixtureUrl + "/evidence/" + id);
  expect(response.ok).toBe(true);
  return response.json();
};

async function fillApplication(page: Page) {
  await page.goto("/apply");
  await page.getByLabel("ENS name", { exact: true }).fill(applicationWallet.name);
  await page.getByLabel("Requested amount (test USDC)", { exact: true }).fill("0.01");
  await page.getByLabel("Encrypted testnet keystore", { exact: true }).setInputFiles({
    name: "testnet.json",
    mimeType: "application/json",
    buffer: Buffer.from(encrypted),
  });
  await page.getByLabel("Keystore password", { exact: true }).fill(applicationWallet.password);
}

async function requestQuote(page: Page) {
  await fillApplication(page);
  const [quote] = await Promise.all([
    page.waitForResponse((response) => applicationRequest(response.request())),
    page.getByRole("button", { name: "Sign consent and review fee" }).click(),
  ]);
  expect(quote.status()).toBe(402);
  return quote;
}

async function forward(route: Route) {
  const request = route.request();
  // Playwright's API request needs the browser metadata checked by the server.
  return route.fetch({
    headers: {
      ...await request.allHeaders(),
      origin: new URL(request.url()).origin,
      "sec-fetch-site": "same-origin",
    },
  });
}

test("signs consent, pays one exact x402 fee, and recovers the decided application by ID", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const quote = await requestQuote(page);
  const draft = quote.request().postDataJSON();
  const id = draft.id as string;
  expect(draft).toMatchObject({
    account: address,
    name: applicationWallet.name,
    principal: 10000,
    termSeconds: 7200,
  });
  expect(draft.consent).toMatch(/^0x[a-fA-F0-9]{130}$/);
  expect(Object.keys(draft).sort()).toEqual(["account", "consent", "expiry", "id", "name", "nonce", "principal", "termSeconds"]);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Download signed consent JSON" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("heirloan-consent-" + id + ".json");
  expect(JSON.parse(await readFile(await download.path(), "utf8"))).toEqual(draft);
  expect(await evidence(id)).toEqual({
    account: address,
    status: "unpaid",
    principal: 10000,
    termSeconds: 7200,
    ledger: [],
  });

  const [paid] = await Promise.all([
    page.waitForResponse((response) => applicationRequest(response.request())),
    page.getByRole("button", { name: "Pay 0.001 test USDC" }).click(),
  ]);
  expect(paid.status()).toBe(202);
  expect(paid.request().postDataJSON()).toEqual(draft);
  const proof = await paid.request().headerValue("payment-signature");
  expect(proof).toBeTruthy();
  await expect.poll(() => evidence(id), { timeout: 15_000 }).toMatchObject({ status: "decided" });
  const record = await evidence(id);
  expect(record.ledger).toEqual([{ tx: expect.stringMatching(/^0\.0\.7162784-\d{10}-\d{9}$/), units: 1000 }]);
  const tx = record.ledger[0].tx as string;

  // Replay the signed proof after settlement and verify that only the original debit remains.
  const replay = await page.request.post("/api/application", {
    data: draft,
    headers: { "payment-signature": proof! },
  });
  expect(replay.status()).toBe(200);
  expect(await evidence(id)).toEqual(record);
  const header = replay.headers()["payment-response"];
  expect(decodePaymentResponseHeader(header!)).toMatchObject({ success: true, network: "hedera:testnet" });

  await page.goto("/apply");
  await page.getByLabel("Application ID", { exact: true }).fill(id);
  const [status] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/application/" + id),
    page.getByRole("button", { name: "Check status" }).click(),
  ]);
  expect(status.ok()).toBe(true);
  expect(await status.json()).toMatchObject({
    applicationId: id,
    status: "decided",
    receipt: { transactionId: tx },
    decision: { action: "decline" },
  });
  await expect(page.getByText("Declined", { exact: true })).toBeVisible();
  await expect(page.locator(`a[href*="${tx}"]`)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("application-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: testInfo.outputPath("application-mobile.png"), fullPage: true });
});

test("rejects a changed payment quote before accepting any debit", async ({ page }) => {
  test.setTimeout(60_000);
  await page.route("**/api/application", async (route) => {
    if (!applicationRequest(route.request())) return route.continue();
    const response = await forward(route);
    expect(response.status()).toBe(402);
    const headers = response.headers();
    const challenge = decodePaymentRequiredHeader(headers["payment-required"]!);
    challenge.accepts[0]!.amount = "1001";
    await route.fulfill({
      response,
      headers: { ...headers, "payment-required": encodePaymentRequiredHeader(challenge) },
    });
  });
  const response = await requestQuote(page);
  await expect(page.getByRole("alert").filter({ hasText: "The payment quote differs" })).toBeVisible();
  await expect(page.getByRole("button", { name: /pay .* test USDC/i })).toHaveCount(0);
  expect(await evidence(response.request().postDataJSON().id)).toMatchObject({ status: "unpaid", ledger: [] });
});

test("recovers the original application when the accepted payment response is lost", async ({ page }) => {
  test.setTimeout(60_000);
  await page.route("**/api/application", async (route) => {
    if (!await route.request().headerValue("payment-signature")) return route.continue();
    const response = await forward(route);
    expect(response.status()).toBe(202);
    await route.abort();
  });
  const quote = await requestQuote(page);
  const id = quote.request().postDataJSON().id as string;
  await page.getByRole("button", { name: "Pay 0.001 test USDC" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The submission response was lost." })).toBeVisible();
  const statusLink = page.getByRole("link", { name: "Permanent status link" });
  await expect(statusLink).toHaveAttribute("href", "/apply?id=" + id + "#application-status");
  await page.reload();
  await expect(page.getByText("Declined", { exact: true })).toBeVisible({ timeout: 15_000 });
  expect(await evidence(id)).toMatchObject({
    status: "decided",
    ledger: [{ tx: expect.stringMatching(/^0\.0\.7162784-/), units: 1000 }],
  });
});
