import { expect, test, type Page } from "@playwright/test";
import { encodeAbiParameters, encodeFunctionData, getAddress, keccak256, parseEventLogs, toHex, type Address, type Hash, type Hex } from "viem";
import { heirloanAbi, loanPayerAbi } from "../web/generated/heirloan";
import { product } from "../web/lib/borrower";
import { connectOperator, operatorChain, operatorRpc } from "./operator-wallet";

const protocol = { address: product, abi: heirloanAbi } as const;
const route = "/manage?tab=admin&section=loans";
const readLoan = (id: bigint) =>
  operatorChain.readContract({ ...protocol, functionName: "loan", args: [id] });
const advanceTo = async (instant: bigint) => {
  await operatorRpc("evm_setNextBlockTimestamp", [Number(instant)]);
  await operatorRpc("evm_mine");
};

let snapshot: string;
let admin: Address;
let borrower: Address;
let outsider: Address;
test.beforeEach(async () => {
  snapshot = await operatorRpc<string>("evm_snapshot");
  const accounts = await operatorRpc<Address[]>("eth_accounts");
  [admin, borrower, outsider] = accounts.map((address) => getAddress(address)) as [Address, Address, Address];
});
test.afterEach(async () => {
  expect(await operatorRpc("evm_revert", [snapshot])).toBe(true);
});

async function drawBookedLoan(page: Page) {
  const offerId = BigInt(process.env.HEIRLOAN_E2E_OFFER!);
  const readOffer = () => operatorChain.readContract({ ...protocol, functionName: "offerTerms", args: [offerId] });
  const before = await readOffer();
  expect(before.loanId).toBe(0n);
  await connectOperator(page, borrower);
  await page.goto("/borrow/offer/" + offerId);
  await page.getByRole("button", { name: "Connect borrower wallet" }).click();
  await page.getByRole("button", { name: /^Draw / }).click();
  await expect(page.getByText("Draw confirmed.", { exact: true })).toBeVisible();
  const link = await page.getByRole("link", { name: "View transaction receipt" }).getAttribute("href");
  const hash = link!.split("/").at(-1) as Hash;
  const receipt = await operatorChain.getTransactionReceipt({ hash });
  expect(receipt.status).toBe("success");
  const events = parseEventLogs({ abi: heirloanAbi, eventName: "Scheduled", logs: receipt.logs });
  expect(events).toHaveLength(1);
  const { loanId, payer, expiry, schedule } = events[0]!.args;
  expect((await readOffer()).loanId).toBe(loanId);
  const loan = await readLoan(loanId);
  expect(loan.status).toBe(1);
  expect(loan.payer).toBe(payer);
  expect(loan.schedule).toBe(schedule);
  expect(expiry).toBe(loan.due + before.config.margin);
  expect(events[0]!.args.gasLimit).toBe(before.config.gasLimit);
  expect(events[0]!.args.reserveTinybars).toBe(before.config.reserve);
  expect(await operatorChain.getBalance({ address: payer })).toBe(before.config.reserve);
  const data = encodeFunctionData({ abi: heirloanAbi, functionName: "finalize", args: [loanId] });
  const simulatedSchedule = keccak256(encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes" }],
    [payer, product, expiry, data],
  ));
  expect(schedule).toBe(getAddress("0x" + simulatedSchedule.slice(-40)));
  return { loanId, loan, expiry, payer, data };
}

async function openLoan(page: Page, signer: Address, id: bigint) {
  await connectOperator(page, signer);
  await page.goto(route);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await page.getByLabel("Loan ID").fill(String(id));
  await page.getByRole("button", { name: "Load loan", exact: true }).click();
  await expect(page.getByText("Loan " + id, { exact: true })).toBeVisible();
}

test("books during browser draw and lets any wallet finalize only after the loan deadline", async ({ page, context }) => {
  const { loanId, loan, payer } = await drawBookedLoan(page);
  const operator = await context.newPage();
  await openLoan(operator, outsider, loanId);
  const finalize = operator.getByRole("button", { name: "Finalize overdue loan" });
  await expect(finalize).toBeDisabled();
  await advanceTo(loan.due);
  await operator.getByRole("button", { name: "Load loan", exact: true }).click();
  await finalize.click();
  await expect.poll(async () => (await readLoan(loanId)).status).toBe(3);
  await expect(operator.getByText("Defaulted", { exact: true })).toBeVisible();
  const finalized = await operator.getByRole("link", { name: "Finalize overdue loan receipt" }).getAttribute("href");
  const receipt = await operatorChain.getTransactionReceipt({ hash: finalized!.split("/").at(-1) as Hash });
  expect(getAddress(receipt.from)).toBe(outsider);
  expect(parseEventLogs({ abi: heirloanAbi, eventName: "Defaulted", logs: receipt.logs })[0]?.args.loanId).toBe(loanId);
  expect(await operatorChain.readContract({ address: payer, abi: loanPayerAbi, functionName: "released" })).toBe(false);
});

test("dispatches booked finalize at its expiry and releases only after a verified admin attestation", async ({ page, context }) => {
  const { loanId, loan, expiry, payer, data } = await drawBookedLoan(page);
  // Anvil has no native HSS scheduler. Dispatch the booked calldata from its payer at expiry.
  await operatorRpc("anvil_impersonateAccount", [payer]);
  await operatorRpc("anvil_setBalance", [payer, toHex(10n ** 18n)]);
  await operatorRpc("evm_setNextBlockTimestamp", [Number(expiry)]);
  const callback = await operatorRpc<Hash>("eth_sendTransaction", [{ from: payer, to: product, data, gas: "0xdbba0" }]);
  expect((await operatorChain.getTransactionReceipt({ hash: callback })).status).toBe("success");
  expect((await readLoan(loanId)).status).toBe(3);
  await operatorRpc("anvil_stopImpersonatingAccount", [payer]);
  const fixture = process.env.HEIRLOAN_SCHEDULE_MIRROR_FIXTURE_URL!;
  expect(new URL(fixture).hostname).toBe("127.0.0.1");
  const native = await fetch(fixture + "/register/" + callback, { method: "POST" });
  const body = await native.text();
  expect(native.ok, body).toBe(true);
  const { nativeHash, transactionId } = JSON.parse(body) as { nativeHash: Hex; transactionId: string };
  const digest = keccak256(nativeHash);
  const adminPage = await context.newPage();
  await openLoan(adminPage, admin, loanId);
  await expect(adminPage.getByRole("button", { name: "Review terminal receipt" })).toBeDisabled();
  await advanceTo(expiry + 1n);

  const outsiderPage = await context.newPage();
  await openLoan(outsiderPage, outsider, loanId);
  await expect(outsiderPage.getByRole("button", { name: "Review terminal receipt" })).toBeDisabled();
  await expect(outsiderPage.getByText("Only a default admin can attest the terminal receipt.")).toBeVisible();
  expect(await operatorChain.readContract({ address: payer, abi: loanPayerAbi, functionName: "released" })).toBe(false);
  await expect(operatorChain.simulateContract({
    address: payer, abi: loanPayerAbi, functionName: "release", account: admin,
  })).rejects.toThrow();

  await adminPage.getByRole("button", { name: "Load loan", exact: true }).click();
  await adminPage.getByRole("button", { name: "Review terminal receipt" }).click();
  await expect(adminPage.getByRole("link", { name: transactionId })).toBeVisible();
  await expect(adminPage.getByText(digest, { exact: true })).toBeVisible();
  const confirm = adminPage.getByRole("button", { name: "Confirm terminal receipt" });
  await expect(confirm).toBeDisabled();
  await adminPage.getByRole("checkbox", { name: "I reviewed this terminal receipt" }).check();
  await confirm.click();
  const link = adminPage.getByRole("link", { name: "Terminal attestation receipt" });
  await expect(link).toBeVisible();
  const hash = (await link.getAttribute("href"))!.split("/").at(-1) as Hash;
  const receipt = await operatorChain.getTransactionReceipt({ hash });
  const [event] = parseEventLogs({ abi: heirloanAbi, eventName: "TerminalReceiptConfirmed", logs: receipt.logs });
  expect(getAddress(receipt.from)).toBe(admin);
  expect(event?.args).toMatchObject({ loanId, payer: loan.payer, nativeReceiptHash: digest });
  expect(await operatorChain.readContract({ address: payer, abi: loanPayerAbi, functionName: "released" })).toBe(true);
  await expect(adminPage.getByText("Released", { exact: true })).toBeVisible();
});
