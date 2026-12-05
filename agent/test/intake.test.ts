import { expect, test } from "bun:test";
import {
  Transaction,
  TransferTransaction,
  PrivateKey,
  TransactionId,
  AccountId,
} from "@hiero-ledger/sdk";
import { privateKeyToAccount } from "viem/accounts";
import {
  applicationId,
  parseApplication,
  sponsorship,
  type Application,
} from "../src/intake/application";
import { inspectTransfer, signTransfer } from "../src/intake/native";

const signer = privateKeyToAccount(("0x" + "11".repeat(32)) as `0x${string}`);
const config = {
  diamond: "0x0000000000000000000000000000000000000011",
  sponsor: "0x0000000000000000000000000000000000000022",
} as const;
const fields = {
  name: "borrower.eth",
  account: signer.address,
  principal: 10000,
  termSeconds: 7200,
  nonce: ("0x" + "aa".repeat(32)) as `0x${string}`,
  expiry: 1100,
};
async function signed(): Promise<Application> {
  const id = applicationId(fields, config);
  return {
    ...fields,
    id,
    consent: await signer.signTypedData(
      sponsorship(fields.account, id, fields.expiry, config),
    ),
  };
}
test("sponsorship commits to every application term and expires", async () => {
  const a = await signed();
  expect(await parseApplication(a, config, 1000)).toEqual(a);
  for (const changed of [
    { name: "other.eth" },
    { principal: 10001 },
    { expiry: 1101 },
    { nonce: "0x" + "bc".repeat(32) },
  ])
    expect(
      parseApplication({ ...a, ...changed }, config, 1000),
    ).rejects.toThrow();
  expect(parseApplication(a, config, 1100)).rejects.toThrow();
});
test("native proof has one expected debit, recipient and app-bound memo on every node", async () => {
  const terms = {
    payer: "0.0.123",
    seller: "0.0.234",
    feePayer: "0.0.345",
    amount: 1000,
    memo: "heirloan:apply:0x" + "ab".repeat(32),
  };
  const wire = await signTransfer(
    terms,
    signer,
    ["0.0.3", "0.0.4"],
    "0.0.345@1234.123456789",
  );
  const key = PrivateKey.fromStringECDSA("11".repeat(32));
  expect(
    key.publicKey.verifyTransaction(
      Transaction.fromBytes(Buffer.from(wire, "base64")),
    ),
  ).toBe(true);
  const sdkTransfer = new TransferTransaction()
    .addTokenTransfer("0.0.429274", terms.payer, -terms.amount)
    .addTokenTransfer("0.0.429274", terms.seller, terms.amount)
    .setTransactionMemo(terms.memo)
    .setTransactionValidDuration(120)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .setTransactionId(TransactionId.fromString("0.0.345@1234.123456789"))
    .freeze();
  await sdkTransfer.sign(key);
  expect(
    inspectTransfer(
      Buffer.from(sdkTransfer.toBytes()).toString("base64"),
      terms,
    ),
  ).toEqual(inspectTransfer(wire, terms));
  expect(inspectTransfer(wire, terms)).toEqual({
    id: "0.0.345@1234.123456789",
    expires: 1354,
  });
  for (const changed of [
    { seller: "0.0.999" },
    { payer: "0.0.124" },
    { memo: "heirloan:risk:xyz" },
    { amount: 1001 },
  ])
    expect(() => inspectTransfer(wire, { ...terms, ...changed })).toThrow();
});

import { Database } from "bun:sqlite";
import type { PaymentRequired } from "@x402/core/types";
import { advance, intake } from "../src/intake/intake";
import { Store, type Row } from "../src/intake/store";
import { mirrorId, network, usdc } from "../src/intake/native";
import { paymentHeader } from "../src/intake/payments";
import type { Services } from "../src/intake/live";
import type { UnderwritingInput } from "../src/underwriting";

const at = 1_800_000_000;
const testPayer = "0.0.123",
  seller = "0.0.234",
  feePayer = "0.0.345",
  appFee = 10000;
async function applicant(n: string) {
  const f = {
    ...fields,
    nonce: ("0x" + n.repeat(32)) as `0x${string}`,
    expiry: at + 3600,
  };
  const id = applicationId(f, config);
  return {
    ...f,
    id,
    consent: await signer.signTypedData(
      sponsorship(f.account, id, f.expiry, config),
    ),
  };
}
function fixture() {
  const db = new Database(":memory:");
  const open = () =>
    new Store(
      {
        exec: (q, ...args) =>
          db.query(q).all(...args) as Record<string, unknown>[],
      },
      (fn) => db.transaction(fn)(),
    );
  const store = open();
  const q = (id: string): PaymentRequired => ({
    x402Version: 2,
    resource: {
      url: "https://example.test/applications/" + id,
      description: id,
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network,
        asset: usdc,
        amount: String(appFee),
        payTo: seller,
        maxTimeoutSeconds: 120,
        extra: { feePayer, assetTransferMethod: "cryptoTransfer" },
      },
    ],
  });
  const confirmed = new Set<string>();
  const settles: string[] = [],
    buys: string[] = [];
  let verifyFails = false,
    signs = 0,
    lostVendorResponse = true;
  const svc: Services = {
    identity: async () => ({ account: signer.address, payer: testPayer }),
    quote: async (id) => q(id),
    verify: async () => {
      if (verifyFails) throw new Error("Temporary verification failure");
    },
    settle: async (_h, _q, _p, id) => {
      settles.push(id);
      confirmed.add(id);
      throw Error("Response lost after settlement");
    },
    reconcile: async (id) =>
      confirmed.has(id)
        ? {
            status: "confirmed",
            transactionId: mirrorId(id),
            timestamp: at + 10 + ".000000000",
          }
        : { status: "pending" },
    prepare: async (r) => {
      const input: UnderwritingInput = {
        applicationId: r.application.id,
        principal: 10000,
        termSeconds: 7200,
        decisionAt: at,
        snapshot: {
          chainId: 296,
          accountId: testPayer,
          evmAddress: signer.address,
          blockNumber: 123,
          consensusTimestamp: at + ".000000000",
          repaid: 0,
          defaulted: 0,
          active: 0,
        },
        calibration: {
          id: "unit",
          defaultCases: 100,
          flaggedDefaults: 90,
          repayCases: 100,
          flaggedRepayments: 5,
        },
        prior: {
          provider: "simulation",
          model: "fixture",
          requestId: "fixture",
          priorBps: 1000,
          flagGivenDefaultBps: 9000,
          flagGivenRepayBps: 500,
        },
        risk: {
          freeCredit: 100000,
          edgeHeadroom: 100000,
          dailyRemaining: 100000,
          checkBudget: 1000,
          paused: false,
        },
        quote: {
          id: "risk-quote",
          asset: usdc,
          price: 10,
          expiresAt: at + 120,
        },
      };
      return { input, quote: q("risk"), url: "https://risk.test/risk-check" };
    },
    signRisk: async (r) => {
      signs++;
      return {
        id: feePayer + "@1800000000.200000000",
        expires: at + 120,
        header: "same-signed-vendor-proof",
        native: {
          payer: seller,
          seller: "0.0.999",
          feePayer,
          memo: r.application.id,
          amount: 10,
        },
        url: "https://risk.test/risk-check",
        quote: q("risk"),
      };
    },
    payRisk: async (_r, v) => {
      buys.push(v.header);
      confirmed.add(v.id);
      if (lostVendorResponse) {
        lostVendorResponse = false;
        throw Error("Lost response");
      }
      return "clear";
    },
  };
  const send = async (a: Application, header?: string) =>
    intake(
      new Request("https://example.test/apply", {
        method: "POST",
        body: JSON.stringify(a),
        headers: header ? { "PAYMENT-SIGNATURE": header } : {},
      }),
      config,
      store,
      () => svc,
      async () => {},
      at * 1000,
    );
  const pay = async (a: Application, nanos = "100000000") => {
    const id = feePayer + "@" + at + "." + nanos;
    const header = paymentHeader(
      q(a.id),
      await signTransfer(
        {
          payer: testPayer,
          seller,
          feePayer,
          amount: appFee,
          memo: "heirloan:apply:" + a.id,
        },
        signer,
        ["0.0.3"],
        id,
      ),
    );
    return { id, header };
  };
  return {
    store,
    open,
    svc,
    q,
    send,
    pay,
    settles,
    buys,
    signs: () => signs,
    setInvalid: (v: boolean) => {
      verifyFails = v;
    },
  };
}
test("native settlement survives an ambiguous response and recreating the service; one vendor proof is reused", async () => {
  const f = fixture(),
    a = await applicant("11"),
    p = await f.pay(a);
  expect((await f.send(a)).status).toBe(402);
  expect((await f.send(a, p.header)).status).toBe(202);
  expect((await f.send(a, p.header)).status).toBe(202);
  const clock = (n: number) => (at + n) * 1000;
  for (const t of [0, 30, 30, 30, 30, 60, 60])
    expect(await advance(f.open(), f.svc, clock(t))).toBe(true);
  const row = f.store.get(a.id)!;
  expect(row.status).toBe("decided");
  expect((row.decision as { action: string }).action).toBe("lend");
  expect(f.settles).toEqual([p.id]);
  expect(f.signs()).toBe(1);
  expect(f.buys).toEqual([
    "same-signed-vendor-proof",
    "same-signed-vendor-proof",
  ]);
  const response = await intake(
    new Request("https://example.test/applications/" + a.id),
    config,
    f.store,
    () => {
      throw Error("Provider down");
    },
    async () => {},
  );
  expect(response.status).toBe(200);
  expect(response.headers.has("PAYMENT-RESPONSE")).toBe(true);
  const events = [];
  for (
    let event = f.store.takeEvent(clock(60));
    event;
    event = f.store.takeEvent(clock(60))
  ) {
    events.push(event.kind);
    expect(
      f
        .open()
        .saveEvent(event, { transaction: "persisted-before-submit" }, null),
    ).toBe(true);
    expect(f.open().saveEvent(event, {}, 0)).toBe(false);
  }
  expect(events).toEqual([
    "application-paid",
    "risk-paid",
    "decision",
    "offer",
  ]);
  const refreshed = await intake(
    new Request("https://example.test/applications/" + a.id),
    config,
    f.store,
    () => f.svc,
    async () => {},
  );
  const displayed = await refreshed.text();
  expect(displayed).not.toContain("persisted-before-submit");
  for (const secret of ["same-signed-vendor-proof", a.consent, p.header])
    expect(displayed).not.toContain(secret);
});
test("invalid proofs do not reserve rows; native ID reuse cannot displace another applicant", async () => {
  const f = fixture(),
    a = await applicant("11"),
    b = await applicant("22"),
    pa = await f.pay(a),
    pb = await f.pay(b);
  await f.send(a);
  await f.send(b);
  expect((await f.send(b, pa.header)).status).toBe(400);
  f.setInvalid(true);
  expect((await f.send(a, pa.header)).status).toBe(503);
  f.setInvalid(false);
  expect((await f.send(a, pa.header)).status).toBe(202);
  expect((await f.send(b, pb.header)).status).toBe(409);
  expect(f.store.get(b.id)?.status).toBe("unpaid");
  expect((await f.send(b, (await f.pay(b, "300000000")).header)).status).toBe(
    202,
  );
});
test("stale leases cannot overwrite a newer job and a retrying job leaves other applications runnable", async () => {
  const f = fixture(),
    a = await applicant("11"),
    b = await applicant("22");
  for (const [i, v] of [a, b].entries())
    await f.send(v, (await f.pay(v, String(i + 1).padStart(9, "0"))).header);
  const first = f.store.take(at * 1000)!;
  const second = f.store.take(at * 1000)!;
  expect(first.row.application.id).not.toBe(second.row.application.id);
  const recovered = f.open().take(at * 1000 + 90001)!;
  expect(
    f.store.save(
      first.row.application.id === recovered.row.application.id
        ? first.row
        : second.row,
      first.version,
      null,
    ),
  ).toBe(false);
});

test("a leased offer recovers its signed bytes and excludes later offers while HCS stays runnable", async () => {
  const f = fixture(),
    a = await applicant("11"),
    b = await applicant("22");
  for (const [i, v] of [a, b].entries()) {
    await f.send(v, (await f.pay(v, String(i + 1).padStart(9, "0"))).header);
    const job = f.store.take(at * 1000)!;
    job.row.status = "decided";
    job.row.decision = { action: "lend" } as NonNullable<Row["decision"]>;
    expect(f.store.save(job.row, job.version, null)).toBe(true);
  }
  const hcs = f.store.takeEvent(10)!;
  expect(hcs.kind).toBe("decision");
  const first = f.store.takeEvent(10)!;
  expect(first.kind).toBe("offer");
  expect(f.store.saveEvent(first, { signed: "private wire" }, 500)).toBe(true);
  const other = f.store.takeEvent(10)!;
  expect(other.kind).toBe("decision");
  expect(f.store.takeEvent(10)).toBeUndefined();
  const retry = f.open().takeEvent(500)!;
  expect(retry.applicationId).toBe(first.applicationId);
  expect(retry.state).toEqual({ signed: "private wire" });
  expect(f.store.publicOffer(first.applicationId)).toEqual({
    status: "pending",
    confirmed: [],
  });
  const recovered = f.open().takeEvent(91_000)!;
  expect(recovered.kind).toBe("decision");
  expect(f.store.saveEvent(hcs, {}, null)).toBe(false);
  expect(f.store.saveEvent(recovered, {}, null)).toBe(true);
  // Recover the second HCS lease before the first EVM transaction completes.
  const secondHcs = f.open().takeEvent(91_000)!;
  expect(secondHcs.kind).toBe("decision");
  expect(f.store.saveEvent(secondHcs, {}, null)).toBe(true);
  const recoveredOffer = f.open().takeEvent(91_000)!;
  expect(recoveredOffer.applicationId).toBe(first.applicationId);
  f.store.saveEvent(
    recoveredOffer,
    { signed: "private wire", status: "funded", offerId: "7" },
    null,
  );
  expect(f.store.publicOffer(first.applicationId)).toEqual({
    status: "funded",
    offerId: "7",
    confirmed: [],
  });
  expect(f.open().takeEvent(91_000)?.applicationId).toBe(b.id);
});

test("Mirror confirmation requires the native receipt, consensus time, memo and exact token transfers", async () => {
  const { reconcile } = await import("../src/intake/payments");
  const id = "0.0.345@1700000000.123456789",
    native = {
      payer: testPayer,
      seller,
      feePayer,
      amount: appFee,
      memo: "test-payment",
    };
  const good = {
    transaction_id: mirrorId(id),
    result: "SUCCESS",
    name: "CRYPTOTRANSFER",
    nonce: 0,
    scheduled: false,
    memo_base64: Buffer.from(native.memo).toString("base64"),
    consensus_timestamp: "1700000001.000000000",
    token_transfers: [
      { token_id: usdc, account: testPayer, amount: -appFee },
      { token_id: usdc, account: seller, amount: appFee },
    ],
  };
  const receipt = (rows: unknown[], watermark = "1700000000.000000000") =>
    reconcile(id, native, 1700000120, async (url) =>
      url.includes("/blocks?")
        ? Response.json({ blocks: [{ timestamp: { to: watermark } }] })
        : Response.json({ transactions: rows }),
    );
  expect(
    await receipt([{ ...good, result: "DUPLICATE_TRANSACTION" }, good]),
  ).toEqual({
    status: "confirmed",
    transactionId: mirrorId(id),
    timestamp: good.consensus_timestamp,
  });
  for (const row of [
    { ...good, memo_base64: "AA==" },
    { ...good, consensus_timestamp: "invalid" },
    { ...good, token_transfers: [good.token_transfers[0]] },
  ])
    expect((await receipt([row])).status).toBe("failed");
  expect(
    (
      await receipt([
        { ...good, nonce: 1 },
        { ...good, scheduled: true },
        { ...good, result: "DUPLICATE_TRANSACTION" },
      ])
    ).status,
  ).toBe("pending");
  expect((await receipt([], "1700000241.000000000")).status).toBe("failed");
});

test("a funded legacy offer resumes once and only a verified draw starts terminal observation", () => {
  const db = new Database(":memory:");
  const open = () =>
    new Store(
      {
        exec: (q, ...args) =>
          db.query(q).all(...args) as Record<string, unknown>[],
      },
      (fn) => db.transaction(fn)(),
    );
  open();
  db.query("INSERT INTO events(app,kind,state,next) VALUES(?,?,?,NULL)").run(
    "application",
    "offer",
    JSON.stringify({ status: "funded", offerId: "17" }),
  );
  const store = open();
  const draw = store.takeEvent(1)!;
  expect(draw.kind).toBe("loan-active");
  expect(draw.state).toEqual({ offerId: "17" });
  expect(
    store.saveEvent(
      draw,
      { offerId: "17", record: { body: { state: "active" } } },
      null,
    ),
  ).toBe(true);
  const terminal = open().takeEvent(2)!;
  expect(terminal.kind).toBe("loan-terminal");
  expect(terminal.state).toEqual({ offerId: "17", activePublished: true });
  expect(
    store.saveEvent(
      terminal,
      { offerId: "17", status: "review-required" },
      null,
    ),
  ).toBe(true);
  expect(store.outcomeNeedsReview("application")).toBe(true);
  expect(open().takeEvent(200_000)).toBeUndefined();
});

test("the seed cannot be quoted a paid application for its own credit", async () => {
  const self = { ...config, sponsor: signer.address };
  const f = { ...fields, expiry: at + 3600 };
  const id = applicationId(f, self);
  const consent = await signer.signTypedData(
    sponsorship(f.account, id, f.expiry, self),
  );
  const { store } = fixture();
  const response = await intake(
    new Request("https://example.test/apply", {
      method: "POST",
      body: JSON.stringify({ ...f, id, consent }),
    }),
    self,
    store,
    () => {
      throw Error("No checkout expected");
    },
    async () => {},
    at * 1000,
  );
  expect(response.status).toBe(400);
  expect(await response.text()).toContain("cannot sponsor itself");
  expect(store.get(id)).toBeUndefined();
});
