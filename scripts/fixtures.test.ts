import { expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet, Transaction, keccak256, type JsonRpcProvider } from "ethers";
import {
  record,
  FixtureTransactions,
  paddedGas,
  TINY,
  HBAR,
} from "./fixture-transactions";
import { expected } from "./default-fixture";
import { boundedFunding, CAP, shortfall } from "./fund-fixture";

test("public loss checks include all outstanding exposure and the live rolling threshold", () => {
  expect(expected("public", 40000n, 9998n)).toBe(1n);
  expect(() => expected("public", 40000n, 9999n)).toThrow();
  expect(expected("isolated", 0n, 0n)).toBe(50000n);
});
test("funding rounds upward to one tinybar and caps the combined amount including fees", () => {
  expect(shortfall(123n, 124n)).toBe(0n);
  expect(shortfall(TINY + 1n, 0n)).toBe(2n * TINY);
  expect(() => boundedFunding(CAP - 3n, 2n, 1n)).not.toThrow();
  expect(() => boundedFunding(CAP - 3n, 2n, 2n)).toThrow();
  expect(() => paddedGas(4_938_205n, 2_030_000_000_000n)).toThrow();
  expect(paddedGas(4_938_205n, 2_030_000_000_000n, 6_000_000n)).toBe(
    6_202_756n,
  );
});
test("write-once journal picks one signed winner across concurrent attempts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "heirloan-fixture-"));
  const records = await Promise.all([
    record(dir, "candidate", { v: 1 }),
    record(dir, "candidate", { v: 2 }),
  ]);
  expect(records[0]).toEqual(records[1]);
  expect((await stat(join(dir, "candidate.json"))).mode & 0o777).toBe(0o600);
});
test("ambiguous relay, restart, dry-run and stale transaction intents preserve one signed hash", async () => {
  const dir = await mkdtemp(join(tmpdir(), "heirloan-fixture-tx-")),
    w = Wallet.createRandom(),
    to = Wallet.createRandom().address;
  const raws: string[] = [];
  let finalized = false;
  const receipt = {
    status: 1,
    from: w.address,
    to,
    hash: "",
    blockNumber: 19,
    gasUsed: 27_000n,
    fee: 1000n,
  };
  const rpc = {
    estimateGas: async () => 35_000n,
    getFeeData: async () => ({ gasPrice: 1n }),
    getBalance: async () => HBAR,
    getTransactionCount: async () => 1,
    getTransactionReceipt: async () => (finalized ? receipt : null),
    getTransaction: async () => null,
    broadcastTransaction: async (raw: string) => {
      raws.push(raw);
      receipt.hash = keccak256(raw);
      if (raws.length === 1) throw Error("Lost relay acknowledgement");
      finalized = true;
    },
    waitForTransaction: async () => receipt,
  } as unknown as JsonRpcProvider;
  await expect(
    new FixtureTransactions(rpc, dir, true).send("edge", w, to, "0x01"),
  ).rejects.toThrow("Lost relay");
  const saved = JSON.parse(await readFile(join(dir, "edge.json"), "utf8"));
  expect(Transaction.from(saved.raw).from).toBe(w.address);
  expect(
    await new FixtureTransactions(rpc, dir, false).send("edge", w, to, "0x01"),
  ).toBeNull();
  await expect(
    new FixtureTransactions(rpc, dir, true).send("edge", w, to, "0x02"),
  ).rejects.toThrow("differs");
  expect(
    await new FixtureTransactions(rpc, dir, true).send("edge", w, to, "0x01"),
  ).toMatchObject(receipt);
  expect(raws).toEqual([saved.raw, saved.raw]);
});

test("scheduled evidence binds timestamp, payer debit, alias or numeric target, calldata and all 48 hash bytes", async () => {
  const { scheduledEvidence, nativeDigest } = await import(
    "./schedule-evidence"
  );
  const target = Wallet.createRandom().address,
    payer = Wallet.createRandom().address,
    schedule = "0x0000000000000000000000000000000000000009";
  const t = "1740000000.123456789",
    hash = Buffer.alloc(48, 7).toString("base64");
  const { Interface } = await import("ethers");
  const args = new Interface(["function finalize(uint256)"]).encodeFunctionData(
    "finalize",
    [3],
  );
  const data: Record<string, unknown> = {
    ["/schedules/0.0.9"]: {
      schedule_id: "0.0.9",
      expiration_time: t,
      executed_timestamp: t,
      payer_account_id: "0.0.21",
    },
    ["/contracts/" + target]: {
      evm_address: target,
      contract_id: "0.0.20",
      deleted: false,
    },
    ["/contracts/" + payer]: {
      evm_address: payer,
      contract_id: "0.0.21",
      deleted: false,
    },
    ["/transactions?timestamp=" + t]: {
      transactions: [
        {
          consensus_timestamp: t,
          entity_id: "0.0.20",
          name: "CONTRACTCALL",
          scheduled: true,
          result: "SUCCESS",
          transaction_id: "0.0.3-1740000000-123456789",
          transaction_hash: hash,
          charged_tx_fee: 30,
          transfers: [{ account: "0.0.21", amount: -30 }],
        },
      ],
    },
  };
  const resultKey = "/contracts/0.0.20/results/" + t;
  const result = {
    to: "0x0000000000000000000000000000000000000014",
    timestamp: t,
    result: "SUCCESS",
    gas_used: 100,
    block_number: 21,
    function_parameters: args,
  };
  const run = () =>
    scheduledEvidence(
      target,
      payer,
      schedule,
      3n,
      600000n,
      async (path) => data[path],
    );
  data[resultKey] = result;
  const actual = await run();
  expect(actual.status).toBe("confirmed");
  if (actual.status === "confirmed") {
    expect(actual.hash.digest).toBe(keccak256(Buffer.alloc(48, 7)));
    expect(actual.gas).toBe(100);
  }
  for (const changed of [
    { to: payer },
    { timestamp: "1740000000.123456788" },
    { result: "CONTRACT_REVERT_EXECUTED" },
    { function_parameters: "0x" },
    { gas_used: 600001 },
  ]) {
    data[resultKey] = { ...result, ...changed };
    await expect(run()).rejects.toThrow();
  }
  expect(() => nativeDigest(Buffer.alloc(32).toString("base64"))).toThrow();
});

test("funding counts actual admin debits including native fees and ignores incoming refunds", async () => {
  const { fundingDebit, bindRequest, openingAllowances } = await import(
    "./fixture-budget"
  );
  const timestamp = "1796436125.000000001",
    admin = "0.0.10499114",
    recipient = "0.0.44",
    beneficiaries = new Set([recipient]);
  const row = (d: number, c: number, result: string) => ({
    consensus_timestamp: timestamp,
    result,
    transfers: [
      { account: admin, amount: d },
      { account: recipient, amount: c },
    ],
  });
  expect(fundingDebit(row(-101, 100, "SUCCESS"), beneficiaries)).toBe(
    101n * 10n ** 10n,
  );
  expect(fundingDebit(row(100, -101, "SUCCESS"), beneficiaries)).toBe(0n);
  expect(fundingDebit(row(-3, 0, "FAIL_INVALID"), beneficiaries)).toBe(
    3n * 10n ** 10n,
  );
  const to = Wallet.createRandom().address;
  const req = {
    from: to,
    to,
    scope: "public",
    step: "fund",
    data: "0x00000000",
    value: String(3n * 10n ** 18n),
  };
  expect(() => bindRequest(req, "public", to, to, to)).toThrow("method");
  expect(() =>
    bindRequest({ ...req, value: "0" }, "public", to, to, to),
  ).toThrow("value");
  expect(openingAllowances("isolated", to, to, [])).toHaveLength(1);
});

test("sweeping recovers only whole tinybars after reserving the full fee ceiling", async () => {
  const { disposable } = await import("./sweep-fixture");
  const unit = 10n ** 10n;
  expect(disposable(99n, 100n)).toBe(0n);
  expect(disposable(2n * unit + 101n, 100n)).toBe(2n * unit);
});
