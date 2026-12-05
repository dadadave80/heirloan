import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { PrivateKey, Transaction } from "@hiero-ledger/sdk";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { privateKeyToAccount } from "viem/accounts";
import { demand, hashPattern } from "../agent/src/intake/application";
import { advance, intake } from "../agent/src/intake/intake";
import type { Services } from "../agent/src/intake/live";
import { mirrorId, network, usdc } from "../agent/src/intake/native";
import { reconcile, unwrap } from "../agent/src/intake/payments";
import { Store } from "../agent/src/intake/store";
import { applicationWallet } from "./application-wallet";

const signer = privateKeyToAccount(applicationWallet.privateKey);
const signerKey = PrivateKey.fromStringECDSA(applicationWallet.privateKey.slice(2));
const origin = "https://agent.heirloan.workers.dev";
const deployment = {
  diamond: "0x0000000000000000000000000000000000000011",
  sponsor: "0x0000000000000000000000000000000000000022",
} as const;
const payer = "0.0.10001";
const seller = "0.0.11736783";
const feePayer = "0.0.7162784";
const fee = 1000;

function quote(id: string): PaymentRequired {
  return {
    x402Version: 2,
    resource: {
      url: origin + "/applications/" + id,
      description: "Heirloan test application",
      mimeType: "application/json",
    },
    accepts: [{
      scheme: "exact",
      network,
      asset: usdc,
      amount: String(fee),
      payTo: seller,
      maxTimeoutSeconds: 120,
      extra: { feePayer, assetTransferMethod: "cryptoTransfer" },
    }],
  };
}

export function startApplicationFixture() {
  const directory = mkdtempSync(join(tmpdir(), "heirloan-application-e2e-"));
  const db = new Database(join(directory, "applications.sqlite"));
  db.run(`CREATE TABLE ledger(
    tx TEXT PRIMARY KEY, application TEXT NOT NULL UNIQUE, units INTEGER NOT NULL, mirror TEXT NOT NULL
  )`);
  const store = new Store(
    { exec: (sql, ...args) => db.query(sql).all(...args) as Record<string, unknown>[] },
    (fn) => db.transaction(fn)(),
  );
  const services: Services = {
    identity: async (name) => {
      demand(name === applicationWallet.name, "Unknown fixture identity");
      return { account: signer.address, payer };
    },
    quote: async (id) => quote(id),
    verify: async (header, challenge, payerId) => {
      assert.equal(payerId, payer);
      const wire = decodePaymentSignatureHeader(header).payload.transaction;
      assert(typeof wire === "string");
      assert(signerKey.publicKey.verifyTransaction(Transaction.fromBytes(Buffer.from(wire, "base64"))));
      assert.equal(challenge.accepts[0]?.amount, String(fee));
    },
    settle: async (header, challenge, payerId, tx) => {
      const id = new URL(challenge.resource.url).pathname.split("/").at(-1)!;
      const parsed = unwrap(header, challenge, payerId, "heirloan:apply:" + id);
      const { native } = parsed;
      assert.equal(parsed.id, tx);
      db.run("INSERT OR IGNORE INTO ledger VALUES (?, ?, ?, ?)", [
        mirrorId(tx), id, native.amount, JSON.stringify({
          transaction_id: mirrorId(tx),
          result: "SUCCESS",
          name: "CRYPTOTRANSFER",
          nonce: 0,
          scheduled: false,
          memo_base64: Buffer.from(native.memo).toString("base64"),
          consensus_timestamp: (Date.now() / 1000).toFixed(9),
          token_transfers: [
            { token_id: usdc, account: native.payer, amount: -native.amount },
            { token_id: usdc, account: native.seller, amount: native.amount },
          ],
        }),
      ]);
    },
    reconcile: (id, terms, expiry) => reconcile(id, terms, expiry, async (url) => {
      const tx = new URL(url).pathname.split("/").at(-1);
      const row = db.query("SELECT mirror FROM ledger WHERE tx=?").get(tx ?? "") as { mirror: string } | null;
      return Response.json({ transactions: row ? [JSON.parse(row.mirror)] : [] });
    }),
    prepare: async ({ application }) => {
      const now = Math.floor(Date.now() / 1000);
      return {
        input: {
          applicationId: application.id,
          decisionAt: now,
          principal: application.principal,
          termSeconds: application.termSeconds,
          snapshot: {
            chainId: 296,
            accountId: payer,
            evmAddress: signer.address,
            blockNumber: 1,
            consensusTimestamp: now + ".000000000",
            repaid: 0,
            defaulted: 0,
            active: 0,
          },
          calibration: { id: "fixture", defaultCases: 100, flaggedDefaults: 90, repayCases: 100, flaggedRepayments: 5 },
          prior: { provider: "simulation", model: "fixture", requestId: "fixture", priorBps: 1000, flagGivenDefaultBps: 9000, flagGivenRepayBps: 500 },
          risk: { freeCredit: 0, edgeHeadroom: 0, dailyRemaining: 0, checkBudget: 0, paused: false },
          quote: { id: "fixture-risk", asset: usdc, price: 1, expiresAt: now + 120 },
        },
        quote: quote("fixture-risk"),
        url: "https://risk.test/risk-check",
      };
    },
    signRisk: async () => { throw Error("Capacity fallback should avoid a risk purchase"); },
    payRisk: async () => { throw Error("Capacity fallback should avoid a risk purchase"); },
  };

  let pending: Promise<boolean> | undefined;
  const alarm = setInterval(() => {
    if (!pending) {
      pending = advance(store, services);
      void pending.finally(() => { pending = undefined; });
    }
  }, 100);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/identity" && request.method === "GET") {
        if (url.searchParams.get("name") !== applicationWallet.name)
          return new Response("Unknown fixture identity", { status: 404 });
        return Response.json({
          name: applicationWallet.name,
          account: signer.address,
          payer,
          ...deployment,
          amount: String(fee),
          payTo: seller,
          apply: origin + "/apply",
        });
      }
      if (url.pathname.startsWith("/evidence/") && request.method === "GET") {
        const id = url.pathname.slice("/evidence/".length);
        if (!hashPattern.test(id)) return new Response(null, { status: 400 });
        const application = store.get(id);
        if (!application) return new Response(null, { status: 404 });
        const ledger = db.query("SELECT tx, units FROM ledger WHERE application=?").all(id);
        return Response.json({
          status: application.status,
          account: application.application.account,
          principal: application.application.principal,
          termSeconds: application.application.termSeconds,
          ledger,
        });
      }
      return intake(request, deployment, store, () => services, async () => {});
    },
  });
  return {
    url: server.url.origin,
    async stop() {
      clearInterval(alarm);
      await server.stop(true);
      await pending;
      db.close();
      rmSync(directory, { force: true, recursive: true });
    },
  };
}
