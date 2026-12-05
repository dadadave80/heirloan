import { expect, test } from "@playwright/test";
import { createPublicClient, createTestClient, createWalletClient, getAddress, http, stringToHex, zeroAddress } from "viem";
import { hederaTestnet } from "viem/chains";
import { applicationId, sponsorship } from "../agent/src/intake/application";
import { heirloanAbi } from "../web/generated/heirloan";
import { product } from "../web/lib/borrower";
import { connectOperator } from "./operator-wallet";

const rpc = process.env.NEXT_PUBLIC_HEIRLOAN_RPC;
if (!rpc || new URL(rpc).hostname !== "127.0.0.1")
  throw Error("Start the local chain with bun run test:e2e.");
const transport = http(rpc);
const chain = createPublicClient({ chain: hederaTestnet, transport });
const anvil = createTestClient({ chain: hederaTestnet, mode: "anvil", transport });
const wallet = createWalletClient({ chain: hederaTestnet, transport });
const diamond = { address: product, abi: heirloanAbi } as const;

test("delegates with applicant consent, adjusts the credit, and creates a confirmed offer", async ({ page }) => {
  test.setTimeout(60_000);
  const snapshot = await anvil.snapshot();
  try {
    const [sponsor, other, child] = (await wallet.getAddresses()).map((address) => getAddress(address));
    if (!sponsor || !other || !child) throw Error("Expected three local wallet accounts.");
    const readAccount = (account: typeof sponsor) =>
      chain.readContract({ ...diamond, functionName: "account", args: [account] });
    const [parentBefore, before] = await Promise.all([readAccount(sponsor), readAccount(child)]);
    expect(before.parent).toBe(zeroAddress);
    expect(before.incoming).toBe(0n);
    const block = await chain.getBlock();
    const fields = {
      name: "operator-browser.eth",
      account: child,
      principal: 9_000,
      termSeconds: 7_200,
      expiry: Number(block.timestamp) + 3_600,
      nonce: stringToHex("browser consent", { size: 32 }),
    };
    const valid = { sponsor, diamond: product };
    const id = applicationId(fields, valid);
    const consent = await wallet.signTypedData({
      account: child,
      ...sponsorship(child, id, fields.expiry, valid),
    });
    const wrong = { sponsor: other, diamond: product };
    const wrongId = applicationId(fields, wrong);
    const wrongConsent = await wallet.signTypedData({
      account: child,
      ...sponsorship(child, wrongId, fields.expiry, wrong),
    });

    await connectOperator(page, sponsor);
    await page.goto("/manage");
    await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
    const switchNetwork = page.getByRole("button", { name: "Switch to Hedera testnet" });
    if (await switchNetwork.isVisible()) await switchNetwork.click();

    await test.step("first delegation requires consent for the selected sponsor", async () => {
      const packet = page.getByLabel("Signed consent JSON");
      await packet.fill(JSON.stringify({ ...fields, id: wrongId, consent: wrongConsent }));
      await page.getByLabel("Additional credit (test USDC)").fill("0.010000");
      await page.getByRole("button", { name: "Create delegation" }).click();
      await expect(page.getByText("Application ID does not bind the requested terms")).toBeVisible();
      expect((await readAccount(child)).parent).toBe(zeroAddress);
      await packet.fill(JSON.stringify({ ...fields, id, consent }));
      await page.getByRole("button", { name: "Create delegation" }).click();
      await expect(page.getByText("Delegation increased to 0.01 test USDC.")).toBeVisible();
      const [after, parent] = await Promise.all([readAccount(child), readAccount(sponsor)]);
      expect(after.parent).toBe(sponsor);
      expect(after.incoming).toBe(10_000n);
      expect(parent.outgoing).toBe(parentBefore.outgoing + 10_000n);
    });

    await test.step("increases an existing delegation", async () => {
      await page.getByLabel("Delegation action").selectOption("increase");
      await page.getByLabel("Child address").fill(child);
      await page.getByLabel("Additional credit (test USDC)").fill("0.004000");
      await page.getByRole("button", { name: "Increase delegation" }).click();
      await expect(page.getByText("Delegation increased to 0.014 test USDC.")).toBeVisible();
      expect((await readAccount(child)).incoming).toBe(14_000n);
    });

    await test.step("reduces an existing delegation", async () => {
      await page.getByLabel("Delegation action").selectOption("reduce");
      await page.getByLabel("Remaining credit (test USDC)").fill("0.012000");
      await page.getByRole("button", { name: "Reduce delegation" }).click();
      await expect(page.getByText("Delegation reduced to 0.012 test USDC.")).toBeVisible();
      const [after, parent] = await Promise.all([readAccount(child), readAccount(sponsor)]);
      expect(after.incoming).toBe(12_000n);
      expect(parent.outgoing).toBe(parentBefore.outgoing + 12_000n);
    });

    await test.step("creates the exact offer from the signed application ID", async () => {
      await page.getByRole("link", { name: "Create an offer for this application" }).click();
      await expect(page.getByLabel("Borrower address")).toHaveValue(child);
      await expect(page.getByLabel("Application ID")).toHaveValue(id);
      const reconnect = page.getByRole("button", { name: "Connect wallet", exact: true }).and(page.locator(":enabled"));
      const connected = page.getByText("Connected wallet", { exact: true });
      await expect(connected.or(reconnect)).toBeVisible();
      if (await reconnect.isVisible()) await reconnect.click();
      if (await switchNetwork.isVisible()) await switchNetwork.click();
      await expect(connected).toBeVisible();
      await page.getByLabel("Principal (test USDC)").fill("0.009000");
      await page.getByLabel("Premium (test USDC)").fill("0.001000");
      await page.getByLabel("Term (seconds)").fill("7200");
      await page.getByLabel("Offer validity (minutes)").fill("60");
      const current = await chain.readContract({ ...diamond, functionName: "offerTerms", args: [2n] });
      expect(current.borrower).toBe(zeroAddress);
      await page.getByRole("button", { name: "Create offer" }).click();
      await expect(page.getByRole("link", { name: "View offer 2" })).toHaveAttribute("href", "/borrow/offer/2");
      const after = await chain.readContract({ ...diamond, functionName: "offerTerms", args: [2n] });
      expect(after).toMatchObject({
        borrower: child, sponsor, applicationId: id, principal: 9_000n,
        interest: 1_000n, term: 7_200n, funder: zeroAddress, loanId: 0n,
      });
      expect(after.expiresAt).toBeGreaterThan((await chain.getBlock()).timestamp);
    });
  } finally {
    await anvil.revert({ id: snapshot });
  }
});
