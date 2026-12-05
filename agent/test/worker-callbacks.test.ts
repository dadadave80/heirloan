import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { keccak256, stringToHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { applicationId, sponsorship } from "../src/intake/application";
import { deploymentConfig } from "../src/intake/live";
import { mirrorId, network, signTransfer, usdc, type TransferTerms } from "../src/intake/native";
import { challenge, paymentHeader, unwrap } from "../src/intake/payments";
import { Store } from "../src/intake/store";
import worker, { Applications, NameSync } from "../src/intake/worker";
import { riskMemo } from "../src/risk/vendor";
import { deployment } from "../../web/generated/heirloan";

type WorkerEnv = Parameters<typeof worker.fetch>[1];
const origin = "https://heirloan.example";
const mirror = "https://testnet.mirrornode.hedera.com";
const applicantKey = ("0x" + "11".repeat(32)) as Hex;
const sponsorKey = ("0x" + "22".repeat(32)) as Hex;
const applicant = privateKeyToAccount(applicantKey);
const sponsor = privateKeyToAccount(sponsorKey);
const feePayer = "0.0.12";
const baseEnv = {
  PUBLIC_ORIGIN: origin,
  SPONSOR_ADDRESS: sponsor.address,
  APPLICATION_SELLER: "0.0.10",
  APPLICATION_FEE_UNITS: "1000",
  RISK_ORIGIN: origin,
  RISK_SELLER: "0.0.11",
  RISK_PRICE_UNITS: "1",
  RISK_BUYER_KEY: sponsorKey,
  GROQ_FREE_TIER: "verified",
  GROQ_API_KEY: "fixture-inactive",
};
const supported = {
  kinds: [{
    network, scheme: "exact", x402Version: 2,
    extra: { feePayer, assetTransferMethods: ["cryptoTransfer"] },
  }],
  signers: { "hedera:*": [feePayer] },
};

function durable() {
  const db = new Database(":memory:");
  let alarm: number | null = null;
  const sql = { exec: (query: string, ...args: (string | number | null)[]) =>
    db.query(query).all(...args) as Record<string, unknown>[] };
  const atomic = <T,>(action: () => T) => db.transaction(action)();
  const state = { storage: {
    sql, transactionSync: atomic,
    getAlarm: async () => alarm,
    setAlarm: async (next: number) => { alarm = next; },
  } } as unknown as DurableObjectState;
  return { db, state, sql, atomic, alarm: () => alarm };
}

function dispatch(path: string, env: WorkerEnv, init?: RequestInit) {
  const req = new Request(origin + path, init);
  return worker.fetch(req as unknown as Parameters<typeof worker.fetch>[0], env) as unknown as Promise<Response> | Response;
}

function mirrorReceipt(id: string, terms: TransferTerms, timestamp: string) {
  return Response.json({ transactions: [{
    transaction_id: mirrorId(id),
    result: "SUCCESS", name: "CRYPTOTRANSFER", nonce: 0, scheduled: false,
    memo_base64: Buffer.from(terms.memo).toString("base64"),
    consensus_timestamp: timestamp,
    token_transfers: [
      { token_id: usdc, account: terms.payer, amount: -terms.amount },
      { token_id: usdc, account: terms.seller, amount: terms.amount },
    ],
  }] });
}

test("the Worker cron wakes the private name object and its alarm commits the Mirror cursor", async () => {
  const d = durable();
  const object = new NameSync(d.state, { NAME_SYNC_MODE: "read-only" });
  const hits: string[] = [];
  const env = {
    ...baseEnv,
    NAME_SYNC: {
      idFromName: (name: string) => name,
      get: (id: string) => {
        expect(id).toBe("product-296");
        return { fetch: (req: Request | string, init?: RequestInit) => {
          const request = req instanceof Request ? req : new Request(req, init);
          hits.push(request.method + " " + new URL(request.url).pathname);
          return object.fetch(request);
        } };
      },
    },
  } as unknown as WorkerEnv;
  const original = globalThis.fetch;
  const watermark = "1796439489.000000009";
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(mirror);
    if (url.pathname.endsWith("/blocks"))
      return Response.json({ blocks: [{ number: 54, timestamp: { to: watermark } }] });
    expect(url.pathname).toBe("/api/v1/contracts/" + deployment!.diamond + "/results/logs");
    expect(url.searchParams.get("timestamp")).toBe("lte:" + watermark);
    return Response.json({ logs: [], links: { next: null } });
  }) as typeof fetch;
  try {
    expect((await dispatch("/_wake", env, { method: "POST" })).status).toBe(404);
    expect((await dispatch("/name-sync/_wake", env, { method: "POST" })).status).toBe(404);
    expect(d.alarm()).toBeNull();
    await worker.scheduled({}, env);
    expect(hits.at(-1)).toBe("POST /_wake");
    const firstWake = d.alarm()!;
    expect(firstWake).toBeGreaterThan(Date.now());
    await worker.scheduled({}, env);
    expect(d.alarm()).toBe(firstWake);
    await object.alarm();
    expect(d.alarm()).toBeGreaterThan(firstWake);
    expect(await (await dispatch("/name-sync", env)).json()).toEqual({
      cursor: watermark, complete: true, edges: [], next: null,
    });
  } finally {
    globalThis.fetch = original;
    d.db.close();
  }
});

test("the routed risk vendor accepts one exact x402 transfer and replays its saved result", async () => {
  const d = durable();
  const env = { ...baseEnv } as unknown as WorkerEnv;
  const object = new Applications(d.state, env);
  env.APPLICATIONS = {
    idFromName: (name: string) => name,
    get: (id: string) => {
      expect(id).toBe("risk-vendor-296");
      return { fetch: (request: Request) => object.fetch(request) };
    },
  } as unknown as WorkerEnv["APPLICATIONS"];
  const subject = {
    applicationId: keccak256(stringToHex("risk callback fixture")),
    account: applicant.address, accountId: "0.0.42", name: "agent.heirloan.eth",
  };
  const terms = {
    payer: baseEnv.APPLICATION_SELLER, seller: baseEnv.RISK_SELLER,
    amount: 1, feePayer, memo: riskMemo(subject),
  };
  const id = feePayer + "@1796439489.000000001";
  const original = globalThis.fetch;
  let transfers = 0;
  let observations = 0;
  let sentProof = "";
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url === "https://api.testnet.blocky402.com/supported")
      return Response.json(supported);
    if (url === "https://api.testnet.blocky402.com/verify" ||
        url === "https://api.testnet.blocky402.com/settle") {
      const { paymentPayload, paymentRequirements } = JSON.parse(String(init?.body));
      expect(paymentPayload.payload.transaction).toBe(sentProof);
      expect(paymentRequirements).toMatchObject({ network, asset: usdc, amount: "1", payTo: terms.seller });
      if (url.endsWith("/verify")) return Response.json({ isValid: true, payer: terms.payer });
      transfers++;
      return Response.json({ success: true, payer: terms.payer, transaction: id, network });
    }
    if (url === mirror + "/api/v1/transactions/" + mirrorId(id))
      return mirrorReceipt(id, terms, "1796439490.000000000");
    if (url === mirror + "/api/v1/accounts/" + subject.accountId) {
      observations++;
      return Response.json({
        account: subject.accountId, evm_address: subject.account,
        deleted: false, created_timestamp: "1796439480.000000000",
      });
    }
    throw Error("Unexpected fixture request " + url);
  }) as typeof fetch;
  const post = (proof?: string) => dispatch("/risk-check", env, {
    method: "POST", body: JSON.stringify(subject),
    headers: proof ? { "PAYMENT-SIGNATURE": proof } : {},
  });
  try {
    const quote = await post();
    expect(quote.status).toBe(402);
    expect(await quote.json()).toMatchObject({ memo: terms.memo });
    expect(transfers).toBe(0);
    const required = decodePaymentRequiredHeader(quote.headers.get("payment-required")!);
    sentProof = await signTransfer(terms, sponsor, ["0.0.3"], id);
    const proof = paymentHeader(required, sentProof);
    const result = { applicationId: subject.applicationId, transactionId: mirrorId(id), finding: "flag" };
    const paid = await post(proof);
    expect(paid.status).toBe(200);
    expect(await paid.json()).toEqual(result);
    expect(await (await post(proof)).json()).toEqual(result);
    expect(transfers).toBe(1);
    expect(observations).toBe(1);
  } finally {
    globalThis.fetch = original;
    d.db.close();
  }
});

test("the application alarm reconciles a paid attempt and publishes the same receipt through the Worker", async () => {
  const d = durable();
  const env = { ...baseEnv } as unknown as WorkerEnv;
  const object = new Applications(d.state, env);
  env.APPLICATIONS = {
    idFromName: (name: string) => name,
    get: (id: string) => {
      expect(id).toBe("hedera-296");
      return { fetch: (request: Request) => object.fetch(request) };
    },
  } as unknown as WorkerEnv["APPLICATIONS"];
  const store = new Store(d.sql, d.atomic);
  const config = deploymentConfig(env);
  let now = 1796439490000;
  const fields = {
    name: "agent.heirloan.eth", account: applicant.address, principal: 10_000,
    termSeconds: 7200, nonce: keccak256(stringToHex("application callback fixture")),
    expiry: Math.floor(now / 1000) + 3600,
  };
  const id = applicationId(fields, config);
  const app = { ...fields, id, consent: await applicant.signTypedData(sponsorship(fields.account, id, fields.expiry, config)) };
  const terms = {
    payer: "0.0.42", seller: baseEnv.APPLICATION_SELLER, feePayer, amount: 1000, memo: "heirloan:apply:" + id,
  };
  const transaction = feePayer + "@1796439489.000000001";
  const wire = await signTransfer(terms, applicant, ["0.0.3"], transaction);
  const original = globalThis.fetch;
  const time = spyOn(Date, "now").mockImplementation(() => now);
  let settled = false;
  let sends = 0;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url === "https://api.testnet.blocky402.com/supported") return Response.json(supported);
    if (url === mirror + "/api/v1/transactions/" + mirrorId(transaction))
      return settled ? mirrorReceipt(transaction, terms, "1796439490.010000000") : new Response(null, { status: 404 });
    if (url === "https://api.testnet.blocky402.com/settle") {
      settled = true;
      sends++;
      return Response.json({ success: true, payer: terms.payer, transaction, network });
    }
    throw Error("Unexpected fixture request " + url);
  }) as typeof fetch;
  try {
    const quote = await challenge(origin, id, terms.seller, terms.amount);
    const proof = paymentHeader(quote, wire);
    const row = store.create({ application: app, payer: terms.payer, quote, status: "unpaid" });
    store.attach(row, { ...unwrap(proof, quote, terms.payer, terms.memo), header: proof }, now);
    await object.alarm();
    expect(sends).toBe(1);
    expect(store.get(id)?.status).toBe("settling");
    expect(d.alarm()).toBeGreaterThan(now);
    now = d.alarm()!;
    await object.alarm();
    const status = await dispatch("/applications/" + id, env);
    expect(await status.json()).toMatchObject({
      applicationId: id, status: "underwriting",
      receipt: { status: "confirmed", transactionId: mirrorId(transaction) },
    });
    expect(decodePaymentResponseHeader(status.headers.get("payment-response")!))
      .toMatchObject({ success: true, payer: terms.payer, network, transaction });
    expect(sends).toBe(1);
  } finally {
    globalThis.fetch = original;
    time.mockRestore();
    d.db.close();
  }
});
