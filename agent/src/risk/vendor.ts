import { keccak256, stringToHex, isAddress } from "viem";
import { normalize } from "viem/ens";
import {
  challenge,
  unpaid,
  unwrap,
  verifyPayment,
  submitPayment,
  reconcile,
} from "../intake/payments";
import {
  InputError,
  demand,
  nativeAccount,
  hashPattern,
} from "../intake/application";
import type { Sql } from "../intake/store";
import { DEMO_POLICY } from "../underwriting";
import { readAge, type Subject } from "./calibration";

export function riskMemo(s: Subject) {
  const fields = [
    s.applicationId,
    s.name,
    s.account.toLowerCase(),
    s.accountId,
  ];
  return (
    "heirloan-risk:" + keccak256(stringToHex(JSON.stringify(fields))).slice(2)
  );
}
function parseSubject(value: unknown): Subject {
  demand(
    value &&
      typeof value === "object" &&
      Object.keys(value).sort().join(",") ===
        "account,accountId,applicationId,name",
    "Invalid risk request fields",
  );
  const s = value as Subject;
  demand(
    typeof s.applicationId === "string" &&
      hashPattern.test(s.applicationId) &&
      BigInt(s.applicationId) !== 0n &&
      typeof s.name === "string" &&
      s.name.length <= 255 &&
      s.name.includes(".") &&
      typeof s.account === "string" &&
      isAddress(s.account) &&
      BigInt(s.account) !== 0n &&
      typeof s.accountId === "string" &&
      nativeAccount.test(s.accountId),
    "Invalid risk subject",
  );
  try {
    demand(normalize(s.name) === s.name, "Invalid risk subject name");
  } catch {
    throw new InputError("Invalid risk subject name");
  }
  return s;
}
type VendorEnv = {
  RISK_ORIGIN?: string;
  RISK_PRICE_UNITS?: string;
  RISK_SELLER?: string;
  APPLICATION_SELLER: string;
};
const services = {
  challenge,
  unwrap,
  verifyPayment,
  submitPayment,
  reconcile,
  readAge,
};
const response = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
export async function riskVendor(
  sql: Sql,
  env: VendorEnv,
  request: Request,
  svc = services,
) {
  try {
    const {
      RISK_ORIGIN: origin,
      RISK_PRICE_UNITS: units,
      RISK_SELLER: seller,
      APPLICATION_SELLER: payer,
    } = env;
    const url = origin + "/risk-check";
    if (
      !origin ||
      new URL(origin).origin !== origin ||
      !origin.startsWith("https://") ||
      !seller ||
      !nativeAccount.test(seller) ||
      !nativeAccount.test(payer) ||
      seller === payer ||
      !units ||
      !/^[1-9]\d{0,3}$/.test(units) ||
      Number(units) > DEMO_POLICY.maxCheckSpend
    )
      return response({ error: "Vendor configuration incomplete" }, 503);
    if (request.method !== "POST" || request.url !== url)
      return response({ error: "Expected risk-check POST" }, 404);
    const reader = request.body?.getReader();
    demand(reader, "Missing risk request body");
    const bytes = new Uint8Array(2048);
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > bytes.length - length) {
        await reader.cancel();
        throw new InputError("Risk request too large");
      }
      bytes.set(value, length);
      length += value.length;
    }
    let body: unknown;
    try {
      body = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, length),
        ),
      );
    } catch {
      throw new InputError("Invalid risk request JSON");
    }
    const subject = parseSubject(body),
      memo = riskMemo(subject);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS risk_checks(app TEXT PRIMARY KEY, memo TEXT NOT NULL, proof TEXT NOT NULL, tx TEXT UNIQUE NOT NULL, attempt TEXT NOT NULL, receipt TEXT, evidence TEXT, result TEXT)",
    );
    const get = () =>
      Array.from(
        sql.exec(
          "SELECT * FROM risk_checks WHERE app=?",
          subject.applicationId,
        ),
      )[0];
    const header = request.headers.get("PAYMENT-SIGNATURE");
    demand(!header || header.length <= 65536, "Risk proof too large");
    const digest = header && keccak256(stringToHex(header));
    let row = get();
    if (!header || !row) {
      const base = await svc.challenge(
        origin,
        subject.applicationId,
        seller,
        Number(units),
      );
      const quote = {
        ...base,
        resource: {
          url,
          description: "Heirloan in-house account-age risk check",
          mimeType: "application/json",
        },
      };
      if (!header) return unpaid(quote, memo);
      const attempt = svc.unwrap(header, quote, payer, memo);
      await svc.verifyPayment(header, quote, payer);
      // One synchronous SQLite insert claims both the application and transaction before settlement.
      const won =
        Array.from(
          sql.exec(
            "INSERT INTO risk_checks(app,memo,proof,tx,attempt) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING app",
            subject.applicationId,
            memo,
            digest!,
            attempt.id,
            JSON.stringify(attempt),
          ),
        ).length === 1;
      if (won) {
        try {
          await svc.submitPayment(header, quote, payer, attempt.id);
        } catch {
          /* A timeout may follow a successful native transfer. */
        }
      }
      row = get();
    }
    if (!row || row.memo !== memo || row.proof !== digest)
      return response(
        { error: "Conflicting risk-check proof or subject" },
        409,
      );
    if (row.result) return response(JSON.parse(String(row.result)));
    const attempt = JSON.parse(String(row.attempt)) as ReturnType<
      typeof unwrap
    >;
    const receipt = row.receipt
      ? (JSON.parse(String(row.receipt)) as Awaited<
          ReturnType<typeof reconcile>
        >)
      : await svc.reconcile(attempt.id, attempt.native, attempt.expires);
    if (receipt.status === "failed")
      return response({ error: "Payment failed or expired" }, 409);
    if (receipt.status !== "confirmed")
      return response({ status: "await-settlement" }, 202);
    sql.exec(
      "UPDATE risk_checks SET receipt=? WHERE app=? AND receipt IS NULL",
      JSON.stringify(receipt),
      subject.applicationId,
    );
    const observation = await svc.readAge(subject, receipt.timestamp);
    const result = {
      applicationId: subject.applicationId,
      transactionId: receipt.transactionId,
      finding: observation.finding,
    };
    sql.exec(
      "UPDATE risk_checks SET result=?,evidence=? WHERE app=? AND result IS NULL",
      JSON.stringify(result),
      JSON.stringify(observation),
      subject.applicationId,
    );
    return response(JSON.parse(String(get()!.result)));
  } catch (error) {
    return error instanceof InputError
      ? response({ error: error.message }, 400)
      : response({ error: "Risk-check service unavailable" }, 503);
  }
}
