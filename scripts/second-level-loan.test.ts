import { expect, test } from "bun:test";
import { withinStageGrant } from "./fund-second-level";
import { grantCapTinybars, nextFeeCap } from "./second-level-loan";
import {
  childName,
  confirmedTokenLeg,
  executionFunding,
  feeCaps,
} from "./second-level-loan";
import { FixtureTransactions, type Signer } from "./fixture-transactions";
import type { JsonRpcProvider } from "ethers";
test("dedicated child name and bounded grant reserve both execution and repayment", () => {
  expect(childName("0.0.11739999")).toBe(
    "agent-11739999.applicant.seed.heirloan.eth",
  );
  expect(() => childName("0x1234")).toThrow();
  expect(executionFunding.borrowerTinybars).toBe(1275000000n);
  expect(executionFunding.borrowerTinybars + feeCaps.associate).toBe(
    1525000000n,
  );
  expect(executionFunding.sponsorTinybars).toBe(180000000n);
});
test("native subsidy, draw and repayment leg require a unique exact USDC transfer", () => {
  const row = {
    transaction_id: "0.0.3-1000000000-000000000",
    consensus_timestamp: "1000000001.000000000",
    nonce: 1,
    result: "SUCCESS",
    charged_tx_fee: 0,
    transfers: [],
    token_transfers: [
      { account: "0.0.41", token_id: "0.0.429274", amount: -1100 },
      { account: "0.0.42", token_id: "0.0.429274", amount: 1100 },
    ],
  };
  expect(confirmedTokenLeg([row], "0.0.41", "0.0.42", 1100)).toBe(row);
  for (const args of [
    [row, row],
    [{ ...row, result: "FAILED" }],
    [{ ...row, token_transfers: row.token_transfers.slice(0, 1) }],
  ])
    expect(() => confirmedTokenLeg(args, "0.0.41", "0.0.42", 1100)).toThrow();
  expect(() => confirmedTokenLeg([row], "0.0.99", "0.0.42", 1100)).toThrow();
});
test("fee cap rejects quotes before signing or submitting a fixture action", async () => {
  const rpc = {
    estimateGas: async () => 100_000n,
    getFeeData: async () => ({ gasPrice: 2_000_000_000_000n }),
    getBalance: async () => 10n ** 20n,
  } as unknown as JsonRpcProvider;
  const signer = {
    address: "0x0000000000000000000000000000000000000001",
  } as Signer;
  await expect(
    new FixtureTransactions(
      rpc,
      "/private/tmp/absent-heirloan-fixture-" + crypto.randomUUID(),
      true,
    ).send("blocked", signer, signer.address, "0x", 0n, 1n),
  ).rejects.toThrow("stage limit");
});

test("parent funding plus fees and cumulative stage charges cannot exceed 15 HBAR", () => {
  const tiny = 10n ** 10n;
  expect(() =>
    withinStageGrant((grantCapTinybars - 1n) * tiny, tiny),
  ).not.toThrow();
  expect(() => withinStageGrant(grantCapTinybars * tiny, tiny)).toThrow();
  expect(nextFeeCap("borrow", 1000000000n)).toBe(130000000n);
  expect(() => nextFeeCap("borrow", 1130000000n)).toThrow();
});
