import { isDeepStrictEqual } from "node:util";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type {
  PaymentPayload,
  PaymentRequirements,
  PaymentRequired,
  SupportedResponse,
} from "@x402/core/types";
import { demand, InputError, nativeAccount } from "./application";
import {
  inspectTransfer,
  mirrorId,
  network,
  usdc,
  type TransferTerms,
} from "./native";

const mirror = "https://testnet.mirrornode.hedera.com";
const facilitator = "https://api.testnet.blocky402.com";
export async function json<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw Error("Upstream HTTP " + res.status);
  return (await res.json()) as T;
}
export async function accountId(address: string) {
  const row = await json<{
    account: string;
    evm_address: string;
    deleted: boolean;
  }>(mirror + "/api/v1/accounts/" + address);
  demand(
    !row.deleted &&
      nativeAccount.test(row.account) &&
      row.evm_address?.toLowerCase() === address.toLowerCase(),
    "Hedera account binding is invalid",
  );
  return row.account;
}
export async function challenge(
  origin: string,
  id: string,
  seller: string,
  amount: number,
  resource: PaymentRequired["resource"] = {
    url: origin + "/applications/" + id,
    description: "Heirloan credit application " + id,
    mimeType: "application/json",
  },
): Promise<PaymentRequired> {
  const supported = await json<SupportedResponse>(facilitator + "/supported");
  const kind = supported.kinds.find(
    (x) => x.network === network && x.scheme === "exact" && x.x402Version === 2,
  );
  const feePayer = kind?.extra?.feePayer;
  if (
    typeof feePayer !== "string" ||
    !nativeAccount.test(feePayer) ||
    feePayer === seller ||
    !supported.signers["hedera:*"]?.includes(feePayer) ||
    !Array.isArray(kind?.extra?.assetTransferMethods) ||
    !kind.extra.assetTransferMethods.includes("cryptoTransfer")
  )
    throw Error("Native testnet facilitator unavailable");
  const terms: PaymentRequirements = {
    scheme: "exact",
    network,
    asset: usdc,
    amount: String(amount),
    payTo: seller,
    maxTimeoutSeconds: 120,
    extra: { feePayer, assetTransferMethod: "cryptoTransfer" },
  };
  return { x402Version: 2, resource, accepts: [terms] };
}
export function unpaid(q: PaymentRequired, memo: string) {
  return Response.json(
    { status: "payment-required", memo, resource: q.resource },
    {
      status: 402,
      headers: {
        "PAYMENT-REQUIRED": encodePaymentRequiredHeader(q),
        "Cache-Control": "no-store",
      },
    },
  );
}
export function unwrap(
  header: string,
  q: PaymentRequired,
  payer: string,
  memo: string,
) {
  demand(header.length < 65536, "Payment proof is too large");
  let proof: PaymentPayload;
  try {
    proof = decodePaymentSignatureHeader(header);
  } catch {
    throw new InputError("Invalid x402 signature header");
  }
  const terms = q.accepts[0]!;
  demand(
    proof.x402Version === 2 &&
      isDeepStrictEqual(proof.accepted, terms) &&
      isDeepStrictEqual(proof.resource, q.resource),
    "Payment differs from the quoted request",
  );
  const native = {
    payer,
    amount: Number(terms.amount),
    seller: terms.payTo,
    memo,
    feePayer: String(terms.extra.feePayer),
  };
  const wire = proof.payload.transaction;
  demand(typeof wire === "string", "Missing native transaction");
  const meta = inspectTransfer(wire, native);
  return { ...meta, native };
}
export function paymentHeader(q: PaymentRequired, wire: string) {
  return encodePaymentSignatureHeader({
    x402Version: 2,
    accepted: q.accepts[0]!,
    resource: q.resource,
    payload: { transaction: wire },
  });
}
export async function verifyPayment(
  header: string,
  q: PaymentRequired,
  payer: string,
) {
  const data = await requestPayment<{ isValid: boolean; payer?: string }>(
    "verify",
    header,
    q,
  );
  demand(
    data.isValid && data.payer === payer,
    "Facilitator could not verify applicant payment",
  );
}
export async function submitPayment(
  header: string,
  q: PaymentRequired,
  payer: string,
  id: string,
) {
  const data = await requestPayment<{
    success: boolean;
    payer?: string;
    transaction?: string;
    network?: string;
  }>("settle", header, q);
  if (
    data.success &&
    (data.network !== network ||
      data.transaction !== id ||
      data.payer !== payer)
  )
    throw Error("Facilitator returned inconsistent settlement");
}
function requestPayment<T>(action: string, header: string, q: PaymentRequired) {
  return json<T>(facilitator + "/" + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      x402Version: 2,
      paymentRequirements: q.accepts[0],
      paymentPayload: decodePaymentSignatureHeader(header),
    }),
  });
}
type MirrorTx = {
  transaction_id: string;
  result: string;
  name: string;
  nonce: number;
  scheduled: boolean;
  memo_base64: string;
  consensus_timestamp: string;
  token_transfers: { token_id: string; account: string; amount: number }[];
};
export type Receipt =
  | { status: "confirmed"; transactionId: string; timestamp: string }
  | { status: "pending" | "failed" };
export async function reconcile(
  id: string,
  t: TransferTerms,
  expires: number,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Receipt> {
  const key = mirrorId(id);
  const r = await request(mirror + "/api/v1/transactions/" + key, {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok && r.status !== 404)
    throw Error("Mirror transaction temporarily unavailable");
  const rows = r.ok
    ? ((await r.json()) as { transactions: MirrorTx[] }).transactions
    : [];
  const relevant = rows.filter(
    (row) =>
      row.transaction_id === key &&
      row.nonce === 0 &&
      !row.scheduled &&
      row.result !== "DUPLICATE_TRANSACTION",
  );
  const tx = relevant.find((row) => row.result === "SUCCESS");
  if (tx) {
    const moves = tx.token_transfers;
    const match =
      tx.name === "CRYPTOTRANSFER" &&
      /^\d{10}\.\d{9}$/.test(tx.consensus_timestamp) &&
      Buffer.from(tx.memo_base64, "base64").toString() === t.memo &&
      moves.length === 2 &&
      moves.some(
        (v) =>
          v.token_id === usdc &&
          v.account === t.payer &&
          v.amount === -t.amount,
      ) &&
      moves.some(
        (v) =>
          v.token_id === usdc &&
          v.account === t.seller &&
          v.amount === t.amount,
      );
    return match
      ? {
          status: "confirmed",
          transactionId: key,
          timestamp: tx.consensus_timestamp,
        }
      : { status: "failed" };
  }
  if (relevant.length) return { status: "failed" };
  if (Date.now() / 1000 > expires + 120) {
    const watermark = await request(
      mirror + "/api/v1/blocks?limit=1&order=desc",
      { redirect: "error", signal: AbortSignal.timeout(12000) },
    );
    if (!watermark.ok) throw Error("Mirror watermark temporarily unavailable");
    const tip = (await watermark.json()) as {
      blocks: { timestamp: { to: string } }[];
    };
    if (Number(tip.blocks[0]?.timestamp.to) > expires + 120)
      return { status: "failed" };
  }
  return { status: "pending" };
}
