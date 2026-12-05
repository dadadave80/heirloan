import os from "node:os";
import { expect, test, spyOn } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet, Transaction, Interface, id, keccak256, type JsonRpcProvider } from "ethers";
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
test("the public depth offer uses its approved cap for signing and funding", async () => {
  const { openingAllowances, stepPolicy } = await import("./fixture-budget");
  const path = Array.from({ length: 8 }, (_, i) => String(i));
  const sponsor = openingAllowances("public", "seed", "buyer", path)[7]!;
  expect(sponsor.address).toBe(path[6]!);
  expect(stepPolicy("public", "offer").fee).toBe(9n * HBAR / 10n);
  expect(sponsor.cost).toBe(stepPolicy("public", "edge-8").fee + stepPolicy("public", "offer").fee);
  expect(stepPolicy("isolated", "offer").fee).toBe(94n * HBAR / 100n);
  expect(CAP).toBe(50n * HBAR);
});
test("public offer funding binds the actual last sponsor, borrower and fixture terms", async () => {
  const { bindRequest } = await import("./fixture-budget");
  const path = Array.from({length: 8}, () => Wallet.createRandom().address);
  const diamond = Wallet.createRandom().address;
  const app = id("Heirloan public depth fixture v1:" + diamond + ":" + path[7]);
  const abi = new Interface(["function offer(address,uint256,uint64,uint256,uint64,bytes32)"]);
  const terms = [path[7]!, 1, 120, 1, 123456, app];
  const bind = (from: string, args: typeof terms) => bindRequest({
    scope: "public", step: "offer", from, to: diamond,
    data: abi.encodeFunctionData("offer", args), value: "0",
  }, "public", diamond, diamond, diamond, path);
  expect(bind(path[6]!, terms)).toBe(9n * HBAR / 10n);
  expect(() => bind(path[0]!, terms)).toThrow("sponsor");
  for (const [index, other] of [[0, path[0]!], [1, 2], [2, 121], [3, 2], [5, id("other")]] as const) {
    const changed = [...terms];
    changed[index] = other;
    expect(() => bind(path[6]!, changed)).toThrow("terms");
  }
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
  const mockUser = spyOn(os, "userInfo").mockReturnValue({
    ...os.userInfo(),
    homedir: dir,
  });
  const priorHome = process.env.HEIRLOAN_FIXTURE_HOME;
  process.env.HEIRLOAN_FIXTURE_HOME = dir;
  try {
    await expect(
      new FixtureTransactions(rpc, dir, true).send("edge", w, to, "0x01"),
    ).rejects.toThrow("Lost relay");
    process.env.HEIRLOAN_FIXTURE_HOME = join(dir, "other-checkout");
    await expect(
      new FixtureTransactions(rpc, join(dir, "other-checkout"), true).send(
        "other-key",
        w,
        to,
        "0x01",
      ),
    ).rejects.toThrow("reserved this signer nonce");
    const saved = JSON.parse(await readFile(join(dir, "edge.json"), "utf8"));
    expect(Transaction.from(saved.raw).from).toBe(w.address);
    expect(
      await new FixtureTransactions(rpc, dir, false).send(
        "edge",
        w,
        to,
        "0x01",
      ),
    ).toBeNull();
    await expect(
      new FixtureTransactions(rpc, dir, true).send("edge", w, to, "0x02"),
    ).rejects.toThrow("differs");
    expect(
      await new FixtureTransactions(rpc, dir, true).send("edge", w, to, "0x01"),
    ).toMatchObject(receipt);
    expect(raws).toEqual([saved.raw, saved.raw]);
  } finally {
    mockUser.mockRestore();
    if (priorHome === undefined) delete process.env.HEIRLOAN_FIXTURE_HOME;
    else process.env.HEIRLOAN_FIXTURE_HOME = priorHome;
  }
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
    charged_tx_fee: 1,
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
  const mixed = row(-101, 100, "SUCCESS");
  mixed.transfers.push({ account: admin, amount: 10 });
  expect(fundingDebit(mixed, beneficiaries)).toBe(101n * 10n ** 10n);
  const nativeCreation = {
    ...row(-115702351, 0, "SUCCESS"),
    name: "CRYPTOCREATEACCOUNT",
    entity_id: recipient,
  };
  expect(fundingDebit(nativeCreation, beneficiaries)).toBe(
    115702351n * 10n ** 10n,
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
  expect(() => bindRequest(req, "public", to, to, to, [])).toThrow("method");
  expect(() =>
    bindRequest({ ...req, value: "0" }, "public", to, to, to, []),
  ).toThrow("value");
  expect(openingAllowances("isolated", to, to, [])).toHaveLength(1);
});

test("sweeping recovers only whole tinybars after reserving the full fee ceiling", async () => {
  const { disposable } = await import("./sweep-fixture");
  const unit = 10n ** 10n;
  expect(disposable(99n, 100n)).toBe(0n);
  expect(disposable(2n * unit + 101n, 100n)).toBe(2n * unit);
});

test("a settled slot binds the EVM hash and credited amount then charges the whole native transfer group", async () => {
  const { settledFundingDebit, ADMIN_ID } = await import("./fixture-budget");
  const hash = "0x" + "11".repeat(32),
    amount = 2n * TINY,
    to = Wallet.createRandom().address,
    stamp = "1796428905.365459178",
    recipient = "0.0.11736783",
    id = "0.0.7314364-1796428897-896928501";
  const parent = {
    name: "ETHEREUMTRANSACTION",
    nonce: 0,
    result: "SUCCESS",
    transaction_id: id,
    consensus_timestamp: stamp,
    transfers: [
      { account: ADMIN_ID, amount: -4 },
      { account: recipient, amount: 2 },
    ],
  };
  const group = {
    transactions: [
      parent,
      { transaction_id: id, transfers: [{ account: ADMIN_ID, amount: -3 }] },
    ],
  };
  const data: Record<string, unknown> = {
    ["/contracts/results/" + hash]: {
      hash,
      block_number: 30,
      result: "SUCCESS",
      timestamp: stamp,
    },
    ["/accounts/" + to]: { account: recipient, evm_address: to },
    ["/transactions?timestamp=" + stamp]: { transactions: [parent] },
    ["/transactions/" + id]: group,
  };
  const run = (v: bigint) =>
    settledFundingDebit(hash, to, v, 30, async (p) => data[p]);
  expect(await run(amount)).toBe(7n * TINY);
  await expect(run(TINY)).rejects.toThrow("credit");
  data["/transactions/" + id] = { ...group, links: { next: "/somewhere" } };
  await expect(run(amount)).rejects.toThrow("Incomplete");
});

test("consensus-confirmed retirement preserves old bytes and unlocks one version for an ordinary retry", async () => {
  const { retireConfirmed, currentStep } = await import(
    "./fixture-transactions"
  );
  const dir = await mkdtemp(join(tmpdir(), "heirloan-retire-")),
    wallet = Wallet.createRandom();
  const raw = await wallet.signTransaction({
    chainId: 296,
    type: 0,
    to: Wallet.createRandom().address,
    nonce: 3,
    gasLimit: 50000n,
    gasPrice: 50n,
  });
  const original = Transaction.from(raw),
    hash = original.hash!;
  await record(dir, "edge-1", { raw, hash });
  let status = 1,
    consumed = 4;
  const rpc = {
    getTransactionReceipt: async () => ({
      status,
      from: wallet.address,
      blockNumber: 101,
    }),
    getTransaction: async () => original,
    getTransactionCount: async () => consumed,
  } as unknown as JsonRpcProvider;
  await expect(
    retireConfirmed(rpc, dir, "edge-1", hash, hash, true),
  ).rejects.toThrow("already succeeded");
  status = 0;
  consumed = 3;
  await expect(
    retireConfirmed(rpc, dir, "edge-1", hash, hash, true),
  ).rejects.toThrow("did not consume");
  consumed = 4;
  await retireConfirmed(rpc, dir, "edge-1", hash, hash, false);
  expect(await currentStep(dir, "edge-1")).toBe("edge-1");
  await retireConfirmed(rpc, dir, "edge-1", hash, hash, true);
  expect(await currentStep(dir, "edge-1")).toBe("edge-1-r1");
  expect(JSON.parse(await readFile(join(dir, "edge-1.json"), "utf8")).raw).toBe(
    raw,
  );
});

test("independent funding scan follows pages, counts hbar1 fees and requires Mirror to cover the current nonce", async () => {
  const { chainFunding, ADMIN_ID } = await import("./fixture-budget");
  let pending = 4;
  const rpc = {
    getTransactionCount: async (_: string, block: number | string) =>
      block === "pending" ? pending : 4,
  } as unknown as JsonRpcProvider;
  const ts = "1796436975.123456789";
  const load = async (path: string): Promise<unknown> => {
    if (path.startsWith("/blocks"))
      return { blocks: [{ timestamp: { to: ts }, number: 950 }] };
    const t = {
      consensus_timestamp: ts,
      result: "SUCCESS",
      charged_tx_fee: 31,
      transfers: [{ account: ADMIN_ID, amount: -1000 }],
    };
    return path.includes("next=1")
      ? { transactions: [t], links: { next: null } }
      : { transactions: [t], links: { next: "/api/v1/transactions?next=1" } };
  };
  expect(await chainFunding(rpc, [], load)).toBe(62n * TINY);
  pending = 5;
  await expect(chainFunding(rpc, [], load)).rejects.toThrow("nonce");
});

test("schedule evidence locates the original draw near schedule creation and normalizes the Mirror alias", async () => {
  const { originalSchedule } = await import("./schedule-evidence");
  const { Interface } = await import("ethers");
  const target = Wallet.createRandom().address,
    payer = Wallet.createRandom().address,
    sch = "0x0000000000000000000000000000000000000009";
  const event = new Interface([
    "event Scheduled(uint256 indexed loanId,address indexed payer,address indexed schedule,uint256 expiry,uint256 gasLimit,uint256 reserveTinybars)",
  ]);
  const log = event.encodeEventLog(event.getEvent("Scheduled")!, [
    3,
    payer,
    sch,
    1800100000,
    600000,
    300000000,
  ]);
  const r = await originalSchedule(target, payer, sch, 3n, async (path) => {
    if (path.includes("/schedules/"))
      return {
        schedule_id: "0.0.9",
        consensus_timestamp: "1796431518.800788582",
      };
    expect(path).toContain("timestamp=gte:1796431516&timestamp=lte:1796431520");
    return {
      logs: [
        {
          address: target.toLowerCase(),
          timestamp: "1796431518.800788581",
          ...log,
        },
      ],
      links: { next: null },
    };
  });
  expect(r.expiry).toBe(1800100000n);
});

test("refund event tinybars match relay wei, native payer debit and original funder net transfer", async () => {
  const { refundAmounts } = await import("./loan-refund");
  const gross = 293770860n,
    fee = 6217940n;
  expect(
    refundAmounts(gross, gross * TINY, 0n, -gross, gross - fee, fee).amountWei,
  ).toBe("2937708600000000000");
  expect(() =>
    refundAmounts(gross, gross, 0n, -gross, gross - fee, fee),
  ).toThrow("wei");
  expect(() =>
    refundAmounts(gross, gross * TINY, 0n, -gross, gross, fee),
  ).toThrow("fee");
});

test("only the exact independently attributed prior-stage receipt is exempt from the fixture fee cap", async () => {
  const { fundingDebit, ADMIN_ID } = await import("./fixture-budget");
  const old = {
    name: "ETHEREUMTRANSACTION",
    result: "SUCCESS",
    consensus_timestamp: "1796450547.067848956",
    entity_id: "0.0.11737004",
    transaction_hash:
      "bSm4XuJLtqDXl+nLVxSlN8k3ivmeWpLe5q+yWo3FWSWG2UqcNDVlo2Lx1uVnVFFH",
    charged_tx_fee: 12847610,
    transfers: [
      { account: ADMIN_ID, amount: -12847610 },
      { account: "0.0.802", amount: 12847610 },
    ],
  };
  expect(fundingDebit(old, new Set())).toBe(0n);
  expect(
    fundingDebit({ ...old, transaction_hash: "different" }, new Set()),
  ).toBe(12847610n * TINY);
  expect(fundingDebit(old, new Set(["0.0.802"]))).toBeGreaterThan(0n);
});

test("combined conservation funding counts one padding allowance, enforces each fee limit and excludes confirmed work", async () => {
  const { combinedOperatingFees } = await import("./conservation");
  const price = 2_000_000_000_000n,
    gas = [172640n, 172654n];
  expect(combinedOperatingFees(gas, price)).toBe(
    (gas[0]! + paddedGas(gas[1]!, price)) * price,
  );
  expect(combinedOperatingFees([gas[0]!], price)).toBe(
    paddedGas(gas[0]!, price) * price,
  );
  expect(() => combinedOperatingFees([], price)).toThrow("operation count");
  expect(() => combinedOperatingFees([600000n], price)).toThrow("ceiling");
});

test("group recovery keeps the sponsor starting balance, pays its own fee, and rejects other balance movements", async () => {
  const { groupResidual } = await import("./conservation-recovery");
  expect(
    groupResidual(100n * TINY, 75n * TINY, 14n * TINY, 39n * TINY, 3n * TINY),
  ).toBe(22n * TINY);
  expect(
    groupResidual(100n * TINY, 101n * TINY, 14n * TINY, 13n * TINY, 3n * TINY),
  ).toBe(0n);
  expect(() =>
    groupResidual(100n * TINY, 75n * TINY, 14n * TINY, 40n * TINY, 3n * TINY),
  ).toThrow("other movements");
});
