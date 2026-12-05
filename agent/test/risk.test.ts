import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { signTransfer } from "../src/intake/native";
import { paymentHeader } from "../src/intake/payments";
import { Database } from "bun:sqlite";
import {
  CALIBRATION,
  ageFinding,
  calibrate,
  readAge,
} from "../src/risk/calibration";
import { evaluate } from "../src/risk/evaluation";
import { riskMemo, riskVendor } from "../src/risk/vendor";
import {
  challenge,
  verifyPayment,
  submitPayment,
  reconcile,
  unwrap,
} from "../src/intake/payments";
import type { Sql } from "../src/intake/store";

const subject = {
  applicationId: "0x" + "a".repeat(64),
  name: "agent.heirloan.eth",
  account: "0x" + "1".repeat(40),
  accountId: "0.0.42",
};
const env = {
  RISK_ORIGIN: "https://demo.example",
  RISK_PRICE_UNITS: "500",
  APPLICATION_SELLER: "0.0.10",
  RISK_SELLER: "0.0.11",
};
const url = env.RISK_ORIGIN + "/risk-check";
function req(header?: string, body = subject) {
  return new Request(url, {
    method: "POST",
    body: JSON.stringify(body),
    headers: header ? { "PAYMENT-SIGNATURE": header } : {},
  });
}
describe("account age risk signal", () => {
  test("one nanosecond either side of cutoff, future/missing/bad history", async () => {
    expect(ageFinding("100.000000001", "1209700.000000000")).toBe("flag");
    expect(ageFinding("100.000000000", "1209700.000000000")).toBe("clear");
    expect(() => ageFinding("101.000000000", "100.999999999")).toThrow();
    const sample = {
      account: subject.accountId,
      evm_address: subject.account,
      deleted: false,
      created_timestamp: "100.000000001",
    };
    const fake = (v: unknown) =>
      (async () => Response.json(v)) as unknown as typeof fetch;
    expect(
      (await readAge(subject, "1209700.000000000", fake(sample))).finding,
    ).toBe("flag");
    for (const patch of [
      { deleted: true },
      { account: "0.0.1" },
      { created_timestamp: "" },
      { evm_address: "0x0" },
    ])
      await expect(
        readAge(subject, "1209700.000000000", fake({ ...sample, ...patch })),
      ).rejects.toThrow();
  });
  test("reproduces separate calibration and paired evaluation including adverse sensitivity", () => {
    expect(calibrate()).toEqual(CALIBRATION);
    const base = evaluate();
    expect(base.defaults).toBe(1279);
    expect(base.policies.map((p) => p.netUnits)).toEqual([
      26896892, 34756376, 28523548, 36754376,
    ]);
    const diva = base.policies[3]!;
    expect(diva.changedDecisions + diva.purchasesWithoutDecisionChange).toBe(
      diva.costUnits / base.price,
    );
    expect(diva.expectedRegretPerCase).toBe(0);
    const stress = evaluate(500, { newGivenDefault: 0.2, newGivenRepay: 0.2 });
    expect(stress.policies[0]!.netUnits).toBeGreaterThan(
      stress.policies[3]!.netUnits,
    );
  });
  test("every subject field binds the native payment memo", () => {
    const memo = riskMemo(subject);
    for (const patch of [
      { applicationId: "0x" + "b".repeat(64) },
      { name: "x.eth" },
      { accountId: "0.0.2" },
      { account: "0x" + "2".repeat(40) },
    ])
      expect(riskMemo({ ...subject, ...patch })).not.toBe(memo);
  });
});

test("paid vendor survives restart, ambiguous settlement, lag, observation outage, concurrent retry and mismatched proofs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heirloan-vendor-"));
  const file = join(dir, "state.sqlite");
  let db = new Database(file);
  const sql = (): Sql => ({
    exec: (q, ...args) => db.query(q).all(...args) as Record<string, unknown>[],
  });
  let submits = 0,
    reads = 0,
    verified = 0,
    pending = true,
    outage = true;
  const key = "0.0.12-100-000000000";
  const svc = {
    challenge: (async () => ({
      x402Version: 2,
      resource: { url },
      accepts: [
        {
          network: "hedera:testnet",
          scheme: "exact",
          asset: "0.0.429274",
          payTo: env.RISK_SELLER,
          amount: "500",
          maxTimeoutSeconds: 120,
          extra: { feePayer: "0.0.12", assetTransferMethod: "cryptoTransfer" },
        },
      ],
    })) as typeof challenge,
    unwrap: ((header, q, payer, memo) => {
      expect(header).toBe("signed");
      expect(q.resource?.url).toBe(url);
      expect(payer).toBe(env.APPLICATION_SELLER);
      return {
        id: "0.0.12@100.000000000",
        expires: 220,
        native: {
          payer,
          memo,
          amount: 500,
          seller: env.RISK_SELLER,
          feePayer: "0.0.12",
        },
      };
    }) as typeof unwrap,
    verifyPayment: (async () => {
      verified++;
    }) as typeof verifyPayment,
    submitPayment: (async () => {
      submits++;
      throw Error("response lost");
    }) as typeof submitPayment,
    reconcile: (async () =>
      pending
        ? { status: "pending" }
        : {
            status: "confirmed",
            transactionId: key,
            timestamp: "100.000000000",
          }) as typeof reconcile,
    readAge: (async () => {
      reads++;
      if (outage) throw Error("temporary");
      return {
        finding: "clear",
        created: "1.000000000",
        asOf: "100.000000000",
        url: "mirror",
      };
    }) as typeof readAge,
  };
  expect((await riskVendor(sql(), env, req(), svc)).status).toBe(402);
  expect((await riskVendor(sql(), env, req("signed"), svc)).status).toBe(202);
  expect(verified).toBe(1);
  expect(submits).toBe(1);
  expect(reads).toBe(0);
  db.close();
  db = new Database(file);
  pending = false;
  expect((await riskVendor(sql(), env, req("signed"), svc)).status).toBe(503);
  outage = false;
  const results = await Promise.all([
    riskVendor(sql(), env, req("signed"), svc),
    riskVendor(sql(), env, req("signed"), svc),
  ]);
  for (const r of results)
    expect(await r.json()).toEqual({
      applicationId: subject.applicationId,
      transactionId: key,
      finding: "clear",
    });
  const calls = reads;
  expect((await riskVendor(sql(), env, req("signed"), svc)).status).toBe(200);
  expect(submits).toBe(1);
  expect(reads).toBe(calls);
  expect(
    (
      await riskVendor(
        sql(),
        env,
        req("signed", { ...subject, name: "other.eth" }),
        svc,
      )
    ).status,
  ).toBe(409);
  expect((await riskVendor(sql(), env, req("other"), svc)).status).toBe(409);
  expect(
    (
      await riskVendor(
        sql(),
        env,
        req("signed", { ...subject, applicationId: "0x" + "b".repeat(64) }),
        svc,
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await riskVendor(
        sql(),
        { ...env, RISK_SELLER: env.APPLICATION_SELLER },
        req(),
        svc,
      )
    ).status,
  ).toBe(503);
  expect(
    (
      await riskVendor(
        sql(),
        env,
        req("signed", { ...subject, accountId: "broken" }),
        svc,
      )
    ).status,
  ).toBe(400);
  db.close();
  rmSync(dir, { recursive: true });
});

test("native x402 signature binds quoted price, seller, buyer and risk subject", async () => {
  const payer = env.APPLICATION_SELLER,
    seller = env.RISK_SELLER,
    feePayer = "0.0.12",
    memo = riskMemo(subject);
  const terms = { payer, seller, feePayer, amount: 500, memo };
  const key = privateKeyToAccount(("0x" + "1".repeat(64)) as `0x${string}`);
  const id = feePayer + "@100.000000000";
  const quote: Awaited<ReturnType<typeof challenge>> = {
    x402Version: 2,
    resource: { url },
    accepts: [
      {
        scheme: "exact",
        network: "hedera:testnet",
        amount: "500",
        asset: "0.0.429274",
        payTo: seller,
        maxTimeoutSeconds: 120,
        extra: { feePayer, assetTransferMethod: "cryptoTransfer" },
      },
    ],
  };
  const wire = await signTransfer(terms, key, ["0.0.3"], id);
  const valid = paymentHeader(quote, wire);
  expect(unwrap(valid, quote, payer, memo).id).toBe(id);
  for (const patch of [
    { amount: 499 },
    { seller: "0.0.41" },
    { payer: "0.0.13" },
    { memo: riskMemo({ ...subject, name: "other.eth" }) },
  ]) {
    const bad = paymentHeader(
      quote,
      await signTransfer({ ...terms, ...patch }, key, ["0.0.3"], id),
    );
    expect(() => unwrap(bad, quote, payer, memo)).toThrow();
  }
});
