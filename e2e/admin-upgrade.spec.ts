import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  createWalletClient, encodeFunctionData, getAddress, http, parseAbi, toFunctionSelector,
  zeroAddress, zeroHash, type Address, type Hash, type Hex,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { heirloanAbi } from "../web/generated/heirloan";
import { asset, product } from "../web/lib/borrower";
import { connectOperator, operatorChain, operatorRpc } from "./operator-wallet";

const diamond = { address: product, abi: heirloanAbi } as const;
const fixtureAbi = parseAbi([
  "constructor(uint256 offset)",
  "function initializeProbe(uint256 value)",
  "function probeValue() view returns (uint256)",
]);
const selector = toFunctionSelector("probeValue()");
const route = () => operatorChain.readContract({ ...diamond, functionName: "facetAddress", args: [selector] });
const value = () => operatorChain.readContract({ address: product, abi: fixtureAbi, functionName: "probeValue" });

let snapshot: string;
let admin: Address;
let outsider: Address;

test.beforeEach(async () => {
  snapshot = await operatorRpc<string>("evm_snapshot");
  const accounts = await operatorRpc<Address[]>("eth_accounts");
  [admin, outsider] = [getAddress(accounts[0]!), getAddress(accounts[2]!)];
});

test.afterEach(async () => {
  expect(await operatorRpc("evm_revert", [snapshot])).toBe(true);
});

async function deployProbe(offset: bigint) {
  const { bytecode } = JSON.parse(await readFile(
    "out/BrowserUpgradeFixture.sol/BrowserUpgradeFixture.json", "utf8",
  )) as { bytecode: { object: Hex } };
  const wallet = createWalletClient({
    chain: hederaTestnet,
    transport: http(process.env.NEXT_PUBLIC_HEIRLOAN_RPC),
    account: admin,
  });
  const hash = await wallet.deployContract({ abi: fixtureAbi, bytecode: bytecode.object, args: [offset] });
  const receipt = await operatorChain.waitForTransactionReceipt({ hash });
  expect(receipt.status).toBe("success");
  expect(receipt.contractAddress).toBeTruthy();
  return getAddress(receipt.contractAddress!);
}

async function openUpgrade(page: Page, address: Address) {
  await connectOperator(page, address);
  await page.goto("/manage?tab=admin&section=upgrade");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
}

const cut = (action: number, facetAddress: Address) =>
  JSON.stringify([{ action, facetAddress, functionSelectors: [selector] }]);

async function review(page: Page, expectedAction: string, current: string, requested: string) {
  await page.getByRole("button", { name: "Review upgrade", exact: true }).click();
  const change = page.getByRole("row").filter({ hasText: selector });
  await expect(change).toContainText(expectedAction);
  await expect(change).toContainText(current);
  await expect(change).toContainText(requested);
  await expect(page.getByRole("button", { name: "Apply upgrade", exact: true })).toBeDisabled();
}

async function apply(page: Page, actionTarget: Address) {
  await page.getByLabel("Type UPGRADE to confirm").fill("UPGRADE");
  await page.getByRole("button", { name: "Apply upgrade", exact: true }).click();
  await expect(page.getByText("Upgrade verified on chain.", { exact: true })).toBeVisible();
  expect(await route()).toBe(actionTarget);
}

test("reviews and applies add, replace, and remove through the admin wallet", async ({ page, context }) => {
  test.setTimeout(60_000);
  const first = await deployProbe(0n);
  const second = await deployProbe(1n);
  expect(await route()).toBe(zeroAddress);

  const denied = await context.newPage();
  await openUpgrade(denied, outsider);
  await expect(denied.getByText("The connected wallet does not hold the default admin role.", { exact: true })).toBeVisible();
  await expect(denied.getByRole("button", { name: "Review upgrade", exact: true })).toBeDisabled();
  expect(await route()).toBe(zeroAddress);
  await denied.close();

  await openUpgrade(page, admin);
  const json = page.getByLabel("Diamond cut JSON");
  const initializer = page.getByLabel("Initializer address");
  const calldata = page.getByLabel("Initializer calldata");
  await json.fill(JSON.stringify([{ action: 0, facetAddress: first, functionSelectors: [selector, selector] }]));
  await page.getByRole("button", { name: "Review upgrade", exact: true }).click();
  await expect(page.getByText("Duplicate selector " + selector + ".", { exact: true })).toBeVisible();
  expect(await route()).toBe(zeroAddress);

  await json.fill(cut(0, first));
  const data = encodeFunctionData({ abi: fixtureAbi, functionName: "initializeProbe", args: [77n] });
  await initializer.fill(first);
  await calldata.fill(data);
  await review(page, "Add", "Unrouted", first);
  await expect(page.getByText(data, { exact: true })).toBeVisible();
  await apply(page, first);
  expect(await value()).toBe(77n);

  await json.fill(cut(1, second));
  await initializer.fill("");
  await calldata.fill("");
  await review(page, "Replace", first, second);
  await apply(page, second);
  expect(await value()).toBe(78n);

  await json.fill(cut(2, zeroAddress));
  await review(page, "Remove", second, "Unrouted");
  await apply(page, zeroAddress);
  await expect(value()).rejects.toThrow();
  const receipts = page.getByRole("link", { name: "Diamond upgrade receipt" });
  await expect(receipts).toHaveCount(3);
  for (const link of await receipts.all()) {
    const hash = (await link.getAttribute("href"))!.split("/").at(-1) as Hash;
    const receipt = await operatorChain.getTransactionReceipt({ hash });
    expect(receipt.status).toBe("success");
    expect(getAddress(receipt.from)).toBe(admin);
    expect(getAddress(receipt.to!)).toBe(product);
  }
});

test("initializes the Diamond and vault through the real deployment fixture only", async () => {
  const [role, facets, underlying, name, symbol, decimals] = await Promise.all([
    operatorChain.readContract({ ...diamond, functionName: "hasRole", args: [zeroHash, admin] }),
    operatorChain.readContract({ ...diamond, functionName: "facetAddresses" }),
    operatorChain.readContract({ ...diamond, functionName: "asset" }),
    operatorChain.readContract({ ...diamond, functionName: "name" }),
    operatorChain.readContract({ ...diamond, functionName: "symbol" }),
    operatorChain.readContract({ ...diamond, functionName: "decimals" }),
  ]);
  expect(role).toBe(true);
  expect(facets).toHaveLength(7);
  expect(getAddress(underlying)).toBe(asset);
  expect(name).toBe("Heirloan Seed USDC");
  expect(symbol).toBe("hlUSDC");
  expect(decimals).toBe(6);
  expect(await operatorChain.readContract({
    ...diamond, functionName: "facetAddress", args: [toFunctionSelector("init()")],
  })).toBe(zeroAddress);
  const nativeInitializer = parseAbi([
    "error InvalidInitialization()",
    "function initialize((address facetAddress, uint8 action, bytes4[] functionSelectors)[] cuts, address init, bytes data)",
  ]);
  await expect(operatorChain.simulateContract({
    address: product, abi: nativeInitializer, functionName: "initialize",
    args: [[], zeroAddress, "0x"], account: admin,
  })).rejects.toThrow(/InvalidInitialization/);
});
