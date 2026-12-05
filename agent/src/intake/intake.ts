import { encodePaymentResponseHeader } from "@x402/core/http";
import {
  parseApplication,
  demand,
  hashPattern,
  InputError,
  type Deployment,
} from "./application";
import { unpaid, unwrap } from "./payments";
import type { Prepared, Services } from "./live";
import { decideUnderwriting } from "../underwriting";
import { Store, type Row } from "./store";

const memo = (id: string) => "heirloan:apply:" + id;
export async function boundedBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  demand(reader, "Request body required");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8000) {
        await reader.cancel();
        throw new InputError("Application body too large");
      }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError("Invalid JSON body");
  }
}
function publicStatus(row: Row, store: Store, http = 200) {
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (row.receipt && row.payment)
    headers["PAYMENT-RESPONSE"] = encodePaymentResponseHeader({
      success: true,
      network: "hedera:testnet",
      payer: row.payer,
      transaction: row.payment.id,
    });
  return Response.json(
    {
      applicationId: row.application.id,
      name: row.application.name,
      status: row.status,
      offer: store.publicOffer(row.application.id),
      ...(store.outcomeNeedsReview(row.application.id)
        ? { loanOutcomeStatus: "review-required" }
        : {}),
      journal: store.publicJournal(row.application.id),
      receipt: row.receipt,
      decision: row.decision,
      checkReceipt: row.vendor?.settled,
      note: row.note,
    },
    { status: http, headers },
  );
}

export async function intake(
  request: Request,
  c: Deployment,
  store: Store,
  services: () => Services,
  wake: () => Promise<void>,
  now = Date.now(),
) {
  const path = new URL(request.url).pathname;
  if (request.method === "GET" && path.startsWith("/applications/")) {
    const id = path.slice("/applications/".length);
    const r = hashPattern.test(id) ? store.get(id) : undefined;
    return r
      ? publicStatus(r, store)
      : new Response("Unknown application", { status: 404 });
  }
  if (request.method !== "POST" || path !== "/apply")
    return new Response(null, { status: 404 });
  let a;
  try {
    a = await parseApplication(await boundedBody(request), c);
  } catch (e) {
    return new Response(
      e instanceof InputError ? e.message : "Invalid application",
      { status: 400 },
    );
  }
  const nowSeconds = Math.floor(now / 1000);
  let row = store.get(a.id);
  if (row && row.status !== "unpaid") {
    if (store.next() !== null || store.nextEvent() !== null) await wake();
    return publicStatus(row, store, row.status === "decided" ? 200 : 202);
  }
  if (a.account.toLowerCase() === c.sponsor.toLowerCase())
    return new Response("The underwriter cannot sponsor itself", {
      status: 400,
    });
  if (a.expiry <= nowSeconds || a.expiry > nowSeconds + 86400)
    return new Response("Sponsorship consent outside intake window", {
      status: 400,
    });
  try {
    const svc = services();
    const actor = await svc.identity(a.name);
    demand(actor.account === a.account, "ENS account does not match consent");
    if (!row) {
      const quote = await svc.quote(a.id);
      row = store.create({
        application: a,
        payer: actor.payer,
        quote,
        status: "unpaid",
      });
    }
    demand(row.payer === actor.payer, "Hedera payment account changed");
    const proof = request.headers.get("PAYMENT-SIGNATURE");
    if (!proof) return unpaid(row.quote, memo(a.id));
    let parsed;
    try {
      parsed = unwrap(proof, row.quote, row.payer, memo(a.id));
    } catch {
      throw new InputError("Native proof differs from the application quote");
    }
    demand(
      parsed.expires > nowSeconds && parsed.expires <= nowSeconds + 150,
      "Native proof outside validity window",
    );
    await svc.verify(proof, row.quote, row.payer);
    await wake();
    try {
      row = store.attach(row, { ...parsed, header: proof }, now);
    } catch (e) {
      if (
        e instanceof Error &&
        e.message === "Payment transaction already claimed"
      )
        return new Response(e.message, { status: 409 });
      throw e;
    }
    await wake();
    return publicStatus(row, store, 202);
  } catch (e) {
    return new Response(
      e instanceof InputError ? e.message : "Intake temporarily unavailable",
      { status: e instanceof InputError ? 400 : 503 },
    );
  }
}

/** All writes are conditional on the durable lease's generation. External retries reuse exactly the persisted proof. */
export async function advance(store: Store, svc: Services, now = Date.now()) {
  const task = store.take(now);
  if (!task) return false;
  const r = task.row as Row<Prepared>,
    version = task.version;
  const seconds = Math.floor(now / 1000);
  const save = (next: number | null = now) => store.save(r, version, next);
  try {
    if (r.status === "settling") {
      const p = r.payment!;
      const receipt = await svc.reconcile(p.id, p.native, p.expires);
      if (receipt.status === "failed") {
        r.status = r.application.expiry <= seconds ? "expired" : "unpaid";
        r.note = "The previous transfer did not settle for this application.";
        delete r.payment;
        save(null);
      } else if (receipt.status === "confirmed") {
        r.receipt = receipt;
        r.status = "underwriting";
        delete r.note;
        save();
      } else {
        if (seconds < p.expires)
          await svc.settle(p.header, r.quote, r.payer, p.id);
        save(now + 5000);
      }
    } else if (r.status === "underwriting" || r.status === "risk-preparation") {
      if (r.application.expiry <= seconds) {
        r.status = "expired";
        r.note = "Consent expired before underwriting completed.";
        save(null);
        return true;
      }
      if (r.status === "underwriting") {
        r.input = await svc.prepare(r);
        const d = decideUnderwriting(r.input.input);
        if (d.action === "buy-check") {
          r.status = "risk-preparation";
          save();
        } else {
          r.decision = d;
          r.status = "decided";
          save(null);
        }
      } else {
        r.vendor = await svc.signRisk(r);
        r.status = "risk-settling";
        save();
      }
    } else if (
      r.status === "risk-settling" ||
      r.status === "risk-observation"
    ) {
      const p = r.vendor!;
      if (!p.settled) {
        const receipt = await svc.reconcile(p.id, p.native, p.expires);
        if (receipt.status === "failed") {
          r.status = "review-required";
          r.note = "Risk payment failed; check the original purchase.";
          save(null);
          return true;
        }
        if (receipt.status === "confirmed") {
          p.settled = receipt;
          r.status = "risk-observation";
          save();
          return true;
        }
      }
      if (
        !p.finding &&
        (p.settled ||
          (seconds < p.expires &&
            seconds < r.input!.input.quote.expiresAt &&
            seconds < r.application.expiry))
      ) {
        const finding = await svc.payRisk(r, p);
        if (finding) p.finding = finding;
      }
      if (p.settled && p.finding) {
        const settledAt = Math.floor(Number(p.settled.timestamp));
        demand(
          settledAt >= r.input!.input.decisionAt &&
            settledAt <= r.input!.input.quote.expiresAt,
          "Risk payment settled outside quote",
        );
        r.decision = decideUnderwriting(r.input!.input, {
          kind: "settled",
          applicationId: r.application.id,
          quoteId: r.input!.input.quote.id,
          transactionId: p.settled.transactionId,
          settledAt,
          asset: "0.0.429274",
          amount: p.native.amount,
          finding: p.finding,
        });
        r.status = "decided";
        delete r.note;
        save(null);
      } else save(now + (p.settled ? 30000 : 5000));
    }
  } catch (e) {
    if (e instanceof InputError) {
      r.status = "review-required";
      r.note =
        "Application evidence or authorization changed; inspect confirmed receipts.";
      save(null);
    } else {
      r.note = "Waiting for confirmed upstream evidence.";
      save(now + 30000);
    }
  }
  return true;
}
