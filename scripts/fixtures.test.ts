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
