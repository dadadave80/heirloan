import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { Wallet, getBytes, keccak256, type SigningKey } from "ethers";
import { AccountId, Client, PublicKey, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import {
  decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePaymentSignatureHeader,
  encodePaymentRequiredHeader, encodePaymentResponseHeader, encodePaymentSignatureHeader,
  HTTPFacilitatorClient, type FacilitatorClient,
} from "@x402/core/http";
import type { PaymentRequirements, SupportedResponse } from "@x402/core/types";
import { ExactHederaScheme, HEDERA_TESTNET_CAIP2, HEDERA_TESTNET_USDC } from "@x402/hedera";

const facilitator = new HTTPFacilitatorClient({ url: "https://api.testnet.blocky402.com" });
const account = /^0\.0\.[1-9]\d*$/;
const dir = new URL("../.env-s4-buyer/", import.meta.url);
const keyFile = new URL("buyer.json", dir);
const passFile = new URL("password", dir);

export function quote(supported: SupportedResponse, payTo: string): PaymentRequirements {
  const kind = supported.kinds.find(k => k.network === HEDERA_TESTNET_CAIP2 && k.scheme === "exact" && k.x402Version === 2);
  const feePayer = kind?.extra?.feePayer;
  assert(typeof feePayer === "string" && account.test(feePayer) && supported.signers["hedera:*"]?.includes(feePayer), "Missing testnet fee payer");
  assert(Array.isArray(kind?.extra?.assetTransferMethods) && kind.extra.assetTransferMethods.includes("cryptoTransfer"), "Native transfers unavailable");
  assert(account.test(payTo) && payTo !== feePayer, "Invalid seller account");
  return { network: HEDERA_TESTNET_CAIP2, asset: HEDERA_TESTNET_USDC, scheme: "exact", amount: "10000",
    payTo, maxTimeoutSeconds: 120, extra: { feePayer, assetTransferMethod: "cryptoTransfer" } };
}

export function buyerSigner(buyer: string, signingKey: SigningKey, expected: PaymentRequirements) {
  const publicKey = PublicKey.fromStringECDSA(signingKey.compressedPublicKey.slice(2));
  assert(account.test(buyer) && buyer !== expected.payTo && buyer !== expected.extra.feePayer, "Buyer must be a distinct account");
  return {
    accountId: buyer,
    async createPartiallySignedTransferTransaction(selected: PaymentRequirements) {
      assert.deepEqual(selected, expected, "Unexpected payment terms");
      const client = Client.forTestnet();
      try {
        const feePayer = AccountId.fromString(String(expected.extra.feePayer));
        const tx = new TransferTransaction()
          .addTokenTransfer(expected.asset, buyer, -BigInt(expected.amount))
          .addTokenTransfer(expected.asset, expected.payTo, BigInt(expected.amount))
          .setTransactionId(TransactionId.generate(feePayer))
          .setTransactionValidDuration(expected.maxTimeoutSeconds)
          .freezeWith(client);
        await tx.signWith(publicKey, async body => {
          const signature = signingKey.sign(keccak256(body));
          return getBytes(signature.r + signature.s.slice(2));
        });
        assert(publicKey.verifyTransaction(tx), "Buyer signature did not verify");
        return Buffer.from(tx.toBytes()).toString("base64");
      } finally {
        client.close();
      }
    },
  };
}

export function resource(terms: PaymentRequirements, api: Pick<FacilitatorClient, "verify" | "settle">, buyer: string) {
  let consumed = false;
  return async (request: Request) => {
    if (request.method !== "GET" || new URL(request.url).pathname !== "/smoke") return new Response(null, { status: 404 });
    const info = { url: request.url, description: "Heirloan testnet payment smoke", mimeType: "application/json" };
    const proof = request.headers.get("PAYMENT-SIGNATURE");
    if (!proof) return new Response(null, { status: 402, headers: {
      "PAYMENT-REQUIRED": encodePaymentRequiredHeader({ x402Version: 2, resource: info, accepts: [terms] }),
      "Cache-Control": "no-store",
    } });
    let payment;
    try { payment = decodePaymentSignatureHeader(proof); }
    catch { return new Response("Malformed payment", { status: 400 }); }
    if (payment.x402Version !== 2 || !isDeepStrictEqual(payment.accepted, terms) || !isDeepStrictEqual(payment.resource, info))
      return new Response("Payment does not match challenge", { status: 402 });
    if (consumed) return new Response("Single-use smoke", { status: 409 });
    consumed = true;
    const verified = await api.verify(payment, terms);
    if (!verified.isValid || verified.payer !== buyer) return new Response("Buyer verification failed", { status: 402 });
    const receipt = await api.settle(payment, terms);
    assert(receipt.success && receipt.network === terms.network && receipt.payer === buyer && /^0\.0\.\d+@\d+\.\d{1,9}$/.test(receipt.transaction), "Settlement unconfirmed; inspect Mirror Node before another run");
    return Response.json({ delivered: true }, { headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(receipt), "Cache-Control": "no-store" } });
  };
}

async function loadBuyer() {
  return Wallet.fromEncryptedJson(await readFile(keyFile, "utf8"), await readFile(passFile, "utf8"));
}

if (import.meta.main) {
  const [command, seller] = process.argv.slice(2);
  if (command === "init-buyer") {
    await mkdir(dir, { mode: 0o700 });
    const password = randomBytes(32).toString("hex");
    const wallet = Wallet.createRandom();
    await writeFile(passFile, password, { mode: 0o600, flag: "wx" });
    // Foundry requires the lowercase V3 crypto field for testnet account activation.
    const encrypted = (await wallet.encrypt(password)).replace('"Crypto":', '"crypto":');
    await writeFile(keyFile, encrypted, { mode: 0o600, flag: "wx" });
    const recovered = await loadBuyer();
    assert.equal(wallet.address, recovered.address);
    console.log(recovered.address);
  } else if (command === "supported") {
    console.log(JSON.stringify(await facilitator.getSupported()));
  } else if (command === "pay" && seller) {
    const terms = quote(await facilitator.getSupported(), seller);
    const wallet = await loadBuyer();
    const mirror = await fetch("https://testnet.mirrornode.hedera.com/api/v1/accounts/" + wallet.address);
    assert(mirror.ok, "Activate and fund the dedicated testnet buyer");
    const buyer = (await mirror.json()).account;
    const signer = new ExactHederaScheme(buyerSigner(buyer, wallet.signingKey, terms));
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 120, fetch: resource(terms, facilitator, buyer) });
    try {
      const url = new URL("/smoke", server.url);
      const unpaid = await fetch(url);
      assert.equal(unpaid.status, 402);
      const required = decodePaymentRequiredHeader(unpaid.headers.get("PAYMENT-REQUIRED") ?? "");
      assert.equal(required.x402Version, 2);
      assert.equal(required.resource.url, url.href);
      assert.deepEqual(required.accepts, [terms]);
      const authorization = await signer.createPaymentPayload(2, terms);
      const paid = await fetch(url, { headers: { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader({
        ...authorization, accepted: terms, resource: required.resource,
      }) } });
      assert.equal(paid.status, 200, "Payment unconfirmed; check Mirror Node before rerunning");
      const receipt = decodePaymentResponseHeader(paid.headers.get("PAYMENT-RESPONSE") ?? "");
      const tx = receipt.transaction.replace("@", "-").replace(/\.(\d+)$/, "-$1");
      console.log(JSON.stringify({ http: [402, 200], terms, buyer, receipt, hashscan: "https://hashscan.io/testnet/transaction/" + tx }));
    } finally {
      await server.stop(true);
    }
  } else {
    throw Error("Usage: bun spikes/S4Payment.ts supported | init-buyer | pay <seller-account-id>");
  }
}
