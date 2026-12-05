import { expect, test } from "@playwright/test";
import { encryptKeystoreJsonSync } from "ethers";
import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { consentData } from "../agent/src/identity/records";
import { applicationWallet } from "./application-wallet";

const fixture = process.env.HEIRLOAN_NAME_SYNC_FIXTURE_URL;
if (!fixture || new URL(fixture).origin !== fixture || new URL(fixture).hostname !== "127.0.0.1")
  throw Error("Start the local name sync fixture with bun run test:e2e.");

test("reviews the indexed nested name, signs consent locally, and verifies the saved proof", async ({ page }) => {
  const signer = privateKeyToAccount(applicationWallet.privateKey);
  const name = "agent-10001.seed.heirloan.eth";
  const keyFile = encryptKeystoreJsonSync(
    { address: signer.address, privateKey: applicationWallet.privateKey },
    applicationWallet.password,
    { scrypt: { N: 1024 } },
  );
  const evidence = async () => (await fetch(fixture + "/evidence")).json();
  expect(await evidence()).toMatchObject({
    proof: null, published: false, edge: { status: "pending", name, account: signer.address },
  });

  await page.goto("/names/consent");
  await page.getByLabel("Encrypted testnet keystore", { exact: true }).setInputFiles({
    name: "testnet.json",
    mimeType: "application/json",
    buffer: Buffer.from(keyFile),
  });
  await page.getByLabel("Keystore password", { exact: true }).fill(applicationWallet.password);
  await page.getByRole("button", { name: "Find assigned name", exact: true }).click();
  const review = page.getByRole("region", { name: "Find your assigned name" });
  await expect(review.getByRole("heading", { name: "Review 30-day consent" })).toBeVisible();
  await expect(review.getByText(name, { exact: true })).toBeVisible();
  expect((await evidence()).proof).toBeNull();

  const start = Math.floor(Date.now() / 1000);
  const submitted = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/name-consent" &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Sign and submit consent", exact: true }).click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  const signed = response.request().postDataJSON();
  expect(Object.keys(signed).sort()).toEqual(["account", "expiresAt", "name", "signature"]);
  expect(signed).toMatchObject({ name, account: signer.address });
  expect(Number(signed.expiresAt)).toBeGreaterThanOrEqual(start + 30 * 86400 - 10);
  expect(Number(signed.expiresAt)).toBeLessThanOrEqual(start + 30 * 86400 + 10);
  expect(await recoverTypedDataAddress({
    ...consentData(name, signer.address, BigInt(signed.expiresAt)),
    signature: signed.signature,
  })).toBe(signer.address);

  await expect(page.getByText("Consent submitted. Waiting for verification.", { exact: true })).toBeVisible();
  await expect.poll(evidence).toMatchObject({
    proof: signed, published: true, edge: { status: "succeeded", ensBlock: "84", hederaBlock: "54" },
  });
  await page.getByRole("button", { name: "Check verification", exact: true }).click();
  await expect(page.getByText("Nested name verified", { exact: true })).toBeVisible();
  await expect(page.locator("a[href='/names?account=" + signer.address + "#identity']")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Nested name verified", { exact: true })).toBeVisible();
  expect((await evidence()).proof).toEqual(signed);
});
