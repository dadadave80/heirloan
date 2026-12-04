import { expect, test } from "bun:test";
import { Wallet } from "ethers";
import { PublicKey, Transaction, TransferTransaction } from "@hiero-ledger/sdk";
import { ExactHederaScheme } from "@x402/hedera";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { SupportedResponse } from "@x402/core/types";
import { buyerSigner, quote, resource } from "./S4Payment";

const buyer = "0.0.1001";
const seller = "0.0.1002";
const feePayer = "0.0.1003";
const supported: SupportedResponse = { kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet",
  extra: { feePayer, assetTransferMethods: ["cryptoTransfer"] } }], signers: { "hedera:*": [feePayer] }, extensions: [] };

test("pays the fixed testnet challenge once with a locally verifiable HTS signature", async () => {
  const terms = quote(supported, seller);
  const wallet = Wallet.createRandom();
  const signer = buyerSigner(buyer, wallet.signingKey, terms);
  await expect(signer.createPartiallySignedTransferTransaction({ ...terms, amount: "10001" })).rejects.toThrow("Unexpected payment terms");
  let settlements = 0;
  const handler = resource(terms, {
    async verify() { return { isValid: true, payer: buyer }; },
    async settle() {
      settlements++;
      return { success: true, network: "hedera:testnet", payer: buyer, transaction: feePayer + "@1796400000.000000001" };
    },
  }, buyer);
  const req = new Request("http://localhost/smoke");
  const first = await handler(req);
  expect(first.status).toBe(402);
  const challenge = decodePaymentRequiredHeader(first.headers.get("payment-required")!);
  expect(challenge.accepts).toEqual([terms]);
  const signed = await new ExactHederaScheme(signer).createPaymentPayload(2, terms);
  const tx = Transaction.fromBytes(Buffer.from(String(signed.payload.transaction), "base64"));
  expect(tx).toBeInstanceOf(TransferTransaction);
  expect(PublicKey.fromStringECDSA(wallet.signingKey.compressedPublicKey.slice(2)).verifyTransaction(tx)).toBe(true);
  expect(tx.transactionId!.accountId!.toString()).toBe(feePayer);
  const entries = (tx as TransferTransaction).tokenTransfers.get(terms.asset)!;
  expect(entries.get(buyer)!.toString()).toBe("-10000");
  expect(entries.get(seller)!.toString()).toBe("10000");
  const proof = encodePaymentSignatureHeader({ ...signed, accepted: terms, resource: challenge.resource });
  const request = new Request(req, { headers: { "payment-signature": proof } });
  expect((await handler(request)).status).toBe(200);
  expect((await handler(request)).status).toBe(409);
  expect(settlements).toBe(1);
});

test("rejects missing native transfer capability", () => {
  expect(() => quote({ ...supported, kinds: [] }, seller)).toThrow();
});
