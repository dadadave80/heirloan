import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { bytesToHex, getAddress, isAddress, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { normalize } from "viem/ens";
import {
  applicationId,
  hashPattern,
  nativeAccount,
  sponsorship,
  type Application,
} from "../../agent/src/intake/application";
import { mirrorId, network, signTransfer, usdc } from "../../agent/src/intake/native";
import type { Stage } from "../../agent/src/intake/store";
import type { UnderwritingDecision } from "../../agent/src/underwriting";

const api = "/api/application";
const apply = "https://agent.heirloan.workers.dev/apply";
const feePayer = "0.0.7162784";
const termSeconds = 7200;
const stages = new Set<Stage>([
  "unpaid", "settling", "underwriting", "risk-preparation", "risk-settling",
  "risk-observation", "decided", "expired", "review-required",
]);
type Terms = {
  name: string;
  account: Address;
  payer: string;
  diamond: Address;
  sponsor: Address;
  amount: string;
  payTo: string;
  apply: string;
};
export type PreparedApplication = {
  application: Application;
  account: PrivateKeyAccount;
  terms: Terms;
  quote: { required: PaymentRequired; memo: string };
};
export type ApplicationStatus = {
  applicationId: Hex;
  name: string;
  status: Stage;
  receipt?: { status: "confirmed"; transactionId: string; timestamp: string };
  decision?: Pick<UnderwritingDecision, "applicationId" | "action" | "reason">;
  offer?: { status: "pending" | "funded" | "review-required"; offerId?: string };
  note?: string;
};

const request = (path: string, init?: RequestInit) =>
  fetch(api + path, {
    ...init,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });

const post = (application: Application, proof?: string) =>
  request("", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(proof ? { "Payment-Signature": proof } : {}),
    },
    body: JSON.stringify(application),
  });

export async function prepareApplication(
  inputName: string,
  inputPrincipal: string,
  keystore: File,
  password: string,
): Promise<PreparedApplication> {
  let name: string;
  try {
    name = normalize(inputName.trim());
  } catch {
    throw Error("Enter a valid ENS name.");
  }
  if (!name.includes(".") || name.length > 255)
    throw Error("Enter a valid ENS name.");
  const principalText = inputPrincipal.trim();
  if (!/^0?\.\d{1,6}$/.test(principalText))
    throw Error("Enter 0.000001 to 0.1 test USDC, with up to six decimal places.");
  const principal = Number(parseUnits(principalText, 6));
  if (principal < 1 || principal > 100_000)
    throw Error("Enter 0.000001 to 0.1 test USDC, with up to six decimal places.");
  if (!keystore.size || keystore.size > 65_536)
    throw Error("Select an encrypted testnet keystore JSON file up to 64 KiB.");

  const response = await request("?name=" + encodeURIComponent(name));
  if (!response.ok)
    throw Error("Could not verify the ENS identity or application service. Check the name and try again.");
  const terms = (await response.json()) as Terms;
  if (
    terms?.name !== name ||
    !isAddress(terms.account) || getAddress(terms.account) === zeroAddress ||
    !isAddress(terms.sponsor) || getAddress(terms.sponsor) === zeroAddress ||
    !isAddress(terms.diamond) || getAddress(terms.diamond) === zeroAddress ||
    typeof terms.payer !== "string" || typeof terms.payTo !== "string" ||
    !nativeAccount.test(terms.payer) || !nativeAccount.test(terms.payTo) ||
    new Set([terms.payer, terms.payTo, feePayer]).size !== 3 ||
    terms.amount !== "1000" || terms.apply !== apply
  ) throw Error("Application terms could not be verified.");

  let account: PrivateKeyAccount;
  try {
    const { decryptKeystoreJson, isKeystoreJson } = await import("ethers");
    const json = await keystore.text();
    if (!isKeystoreJson(json)) throw Error("Expected an encrypted keystore");
    const decrypted = await decryptKeystoreJson(json, password);
    account = privateKeyToAccount(decrypted.privateKey as Hex);
  } catch {
    throw Error("Could not unlock the encrypted keystore. Check the file and password.");
  }
  if (account.address !== getAddress(terms.account))
    throw Error("The keystore account differs from the ENS operating account.");

  const fields = {
    name,
    account: account.address,
    principal,
    termSeconds,
    nonce: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
    expiry: Math.floor(Date.now() / 1000) + 4 * 3600,
  };
  const id = applicationId(fields, terms);
  const consent = await account.signTypedData(sponsorship(account.address, id, fields.expiry, terms));
  const application = { ...fields, id, consent };
  const quoted = await post(application);
  if (quoted.status !== 402)
    throw Error("Could not obtain a payment quote for the signed application (HTTP " + quoted.status + ").");
  const { memo } = await quoted.json() as { memo?: string };
  let required: PaymentRequired;
  try {
    required = decodePaymentRequiredHeader(quoted.headers.get("Payment-Required") ?? "");
  } catch {
    throw Error("The application service returned an invalid payment quote.");
  }
  const accepted = required.accepts?.[0];
  if (
    required.x402Version !== 2 ||
    !Array.isArray(required.accepts) || required.accepts.length !== 1 ||
    required.resource?.url !== new URL(terms.apply).origin + "/applications/" + id ||
    required.resource?.mimeType !== "application/json" ||
    accepted?.scheme !== "exact" || accepted.asset !== usdc || accepted.network !== network ||
    accepted.amount !== terms.amount || accepted.payTo !== terms.payTo ||
    accepted.maxTimeoutSeconds !== 120 || accepted.extra?.feePayer !== feePayer ||
    accepted.extra?.assetTransferMethod !== "cryptoTransfer" ||
    memo !== "heirloan:apply:" + id
  ) throw Error("The payment quote differs from the verified Heirloan terms.");
  return { application, account, terms, quote: { required, memo } };
}

export async function createPayment({ application, account, terms, quote }: PreparedApplication) {
  const start = Date.now() - 2000;
  const seconds = Math.floor(start / 1000);
  if (application.expiry <= Math.floor(Date.now() / 1000))
    throw Error("Sponsorship consent expired. Start a new application.");
  const nanos = (start % 1000) * 1e6 + (
    crypto.getRandomValues(new Uint32Array(1))[0]! % 1e6
  );
  const id = feePayer + "@" + seconds + "." + String(nanos).padStart(9, "0");
  const transaction = await signTransfer({
    payer: terms.payer,
    seller: terms.payTo,
    feePayer,
    amount: Number(terms.amount),
    memo: quote.memo,
  }, account, ["0.0.3", "0.0.4", "0.0.5"], id);
  return {
    proof: encodePaymentSignatureHeader({
      x402Version: 2,
      resource: quote.required.resource,
      accepted: quote.required.accepts[0]!,
      payload: { transaction },
    }),
    expires: seconds + 120,
    transactionId: mirrorId(id),
  };
}

async function readStatus(response: Response, id: string): Promise<ApplicationStatus> {
  const value = (await response.json()) as ApplicationStatus;
  if (value?.applicationId !== id || typeof value.name !== "string" || !stages.has(value.status))
    throw Error("The application service returned a mismatched status record.");
  if (value.receipt !== undefined) {
    try {
      const receipt = value.receipt;
      const payment = decodePaymentResponseHeader(response.headers.get("Payment-Response") ?? "");
      if (
        receipt?.status !== "confirmed" ||
        !/^0\.0\.[1-9]\d{0,17}-\d{1,11}-\d{9}$/.test(receipt.transactionId) ||
        !/^\d{10}\.\d{9}$/.test(receipt.timestamp) ||
        payment.success !== true || payment.network !== network ||
        !nativeAccount.test(payment.payer ?? "") ||
        !/^0\.0\.[1-9]\d{0,17}@\d{1,11}\.\d{9}$/.test(payment.transaction) ||
        mirrorId(payment.transaction) !== receipt.transactionId
      ) throw Error("Invalid payment receipt");
    } catch {
      throw Error("The payment receipt does not match the application record.");
    }
  }
  if (value.offer !== undefined && (
    !["pending", "funded", "review-required"].includes(value.offer?.status) ||
    (value.offer.status === "funded" && (
      typeof value.offer.offerId !== "string" || !/^[1-9]\d{0,77}$/.test(value.offer.offerId)
    ))
  )) throw Error("The application has an invalid offer record.");
  if (value.decision !== undefined && (
    value.decision?.applicationId !== id ||
    !["lend", "decline", "buy-check", "await-settlement", "await-observation"].includes(value.decision.action) ||
    typeof value.decision.reason !== "string"
  )) throw Error("The decision does not match the application record.");
  if (value.note !== undefined && typeof value.note !== "string")
    throw Error("The application service returned an invalid status note.");
  return value;
}

export async function submitPayment(application: Application, proof: string): Promise<ApplicationStatus> {
  let response: Response;
  try {
    response = await post(application, proof);
  } catch {
    throw Error("The submission response was lost. Check this application ID before trying again.");
  }
  if (response.status !== 200 && response.status !== 202)
    throw Error("Payment submission returned HTTP " + response.status + ". Check this application ID before trying again.");
  return readStatus(response, application.id);
}

export async function getApplicationStatus(id: string): Promise<ApplicationStatus | null> {
  if (!hashPattern.test(id)) throw Error("Enter a complete application ID.");
  const response = await request("/" + id);
  if (response.status === 404) return null;
  if (!response.ok) throw Error("Application status is temporarily unavailable. Try again.");
  return readStatus(response, id);
}
