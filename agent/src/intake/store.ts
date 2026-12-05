import type { UnderwritingDecision } from "../underwriting";
import type { Application } from "./application";
import type { PaymentRequired } from "@x402/core/types";
import type { Receipt } from "./payments";
import type { TransferTerms } from "./native";

export type Payment = {
  id: string;
  expires: number;
  header: string;
  native: TransferTerms;
};
export type Row<T = unknown> = {
  application: Application;
  payer: string;
  quote: PaymentRequired;
  status: Stage;
  payment?: Payment;
  receipt?: Extract<Receipt, { status: "confirmed" }>;
  input?: T;
  vendor?: VendorAttempt;
  decision?: UnderwritingDecision;
  note?: string;
};
export type Stage =
  | "unpaid"
  | "settling"
  | "underwriting"
  | "risk-preparation"
  | "risk-settling"
  | "risk-observation"
  | "decided"
  | "expired"
  | "review-required";
export type VendorAttempt = Payment & {
  finding?: "flag" | "clear";
  url: string;
  quote: PaymentRequired;
  settled?: Extract<Receipt, { status: "confirmed" }>;
};
export type Sql = {
  exec: (
    query: string,
    ...args: (string | number | null)[]
  ) => Iterable<Record<string, unknown>>;
};
export type EventKind =
  | "application-paid"
  | "risk-paid"
  | "decision"
  | "offer"
  | "loan-active"
  | "loan-terminal";
export type EventLease = {
  applicationId: string;
  kind: EventKind;
  version: number;
  state: unknown;
};
// A funded EVM transaction keeps its nonce lane through reconciliation. HCS events and other applicants remain runnable.
const eligibleEvent =
  "(kind!='offer' OR rowid=(SELECT min(rowid) FROM events WHERE kind='offer' AND next IS NOT NULL))";
export class Store {
  constructor(
    private sql: Sql,
    private atomic: <T>(fn: () => T) => T,
  ) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS apps(id TEXT PRIMARY KEY, body TEXT NOT NULL, next INTEGER, generation INTEGER NOT NULL DEFAULT 0)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS events(app TEXT NOT NULL,kind TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'null',next INTEGER,generation INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(app,kind))",
    );
    this.queueLoanWatches();
    sql.exec("CREATE INDEX IF NOT EXISTS event_due ON events(next)");
    sql.exec("CREATE INDEX IF NOT EXISTS due ON apps(next)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS proofs(tx TEXT PRIMARY KEY, app TEXT NOT NULL)",
    );
  }
  private queueLoanWatches(app?: string) {
    // Completed rows from earlier Worker versions are eligible on the first cold start.
    const source =
      " FROM events WHERE next IS NULL AND " + (app ? "app=? AND " : "");
    const args = app ? [app] : [];
    const insert =
      "INSERT OR IGNORE INTO events(app, kind, state, next) SELECT app, ";
    this.sql.exec(
      insert +
        "'loan-active',json_object('offerId',json_extract(state,'$.offerId')),0" +
        source +
        "kind='offer' AND json_extract(state,'$.status')='funded'",
      ...args,
    );
    this.sql.exec(
      insert +
        "'loan-terminal',json_object('offerId',json_extract(state,'$.offerId'),'activePublished',json('true')),0" +
        source +
        "kind='loan-active' AND json_extract(state,'$.record.body.state')='active'",
      ...args,
    );
  }
  get(id: string): Row | undefined {
    const row = Array.from(
      this.sql.exec("SELECT body FROM apps WHERE id=?", id),
    )[0];
    return row ? JSON.parse(String(row.body)) : undefined;
  }
  create(row: Row) {
    this.sql.exec(
      "INSERT OR IGNORE INTO apps(id,body) VALUES(?,?)",
      row.application.id,
      JSON.stringify(row),
    );
    return this.get(row.application.id)!;
  }
  attach(row: Row, payment: Payment, now: number) {
    return this.atomic(() => this.reserve(row, payment, now));
  }
  private reserve(row: Row, payment: Payment, now: number) {
    const current = this.get(row.application.id)!;
    if (current.status !== "unpaid") return current;
    const owner = Array.from(
      this.sql.exec(
        "INSERT INTO proofs(tx,app) VALUES(?,?) ON CONFLICT(tx) DO NOTHING RETURNING app",
        payment.id,
        row.application.id,
      ),
    );
    if (!owner.length) throw Error("Payment transaction already claimed");
    current.payment = payment;
    current.status = "settling";
    this.sql.exec(
      "UPDATE apps SET body=?,next=?,generation=generation+1 WHERE id=?",
      JSON.stringify(current),
      now,
      row.application.id,
    );
    return current;
  }
  take(now: number) {
    const leased = Array.from(
      this.sql.exec(
        "UPDATE apps SET next=?,generation=generation+1 WHERE id=(SELECT id FROM apps WHERE next<=? ORDER BY next,id LIMIT 1) RETURNING body,generation",
        now + 90_000,
        now,
      ),
    )[0];
    return leased
      ? {
          row: JSON.parse(String(leased.body)) as Row,
          version: Number(leased.generation),
        }
      : undefined;
  }
  save(row: Row, version: number, next: number | null) {
    return this.atomic(() => {
      const updated =
        Array.from(
          this.sql.exec(
            "UPDATE apps SET body=?,next=?,generation=generation+1 WHERE id=? AND generation=? RETURNING id",
            JSON.stringify(row),
            next,
            row.application.id,
            version,
          ),
        ).length === 1;
      if (!updated) return false;
      const enqueue = (kind: EventKind) =>
        this.sql.exec(
          "INSERT OR IGNORE INTO events(app,kind,next) VALUES(?,?,0)",
          row.application.id,
          kind,
        );
      if (row.receipt) enqueue("application-paid");
      if (row.vendor?.settled) enqueue("risk-paid");
      if (row.status === "decided") {
        enqueue("decision");
        if (row.decision?.action === "lend") enqueue("offer");
      }
      return true;
    });
  }
  takeEvent(now: number): EventLease | undefined {
    const event = Array.from(
      this.sql.exec(
        "UPDATE events SET next=?,generation=generation+1 WHERE rowid=(SELECT rowid FROM events WHERE next<=? AND " +
          eligibleEvent +
          " ORDER BY next,rowid LIMIT 1) RETURNING app,kind,state,generation",
        now + 90_000,
        now,
      ),
    )[0];
    if (!event) return undefined;
    return {
      applicationId: String(event.app),
      kind: event.kind as EventKind,
      state: JSON.parse(String(event.state)),
      version: Number(event.generation),
    };
  }
  saveEvent(lease: EventLease, state: unknown, next: number | null) {
    return this.atomic(() => {
      const saved =
        Array.from(
          this.sql.exec(
            "UPDATE events SET state=?,next=?,generation=generation+1 WHERE app=? AND kind=? AND generation=? RETURNING app",
            JSON.stringify(state),
            next,
            lease.applicationId,
            lease.kind,
            lease.version,
          ),
        ).length === 1;
      if (
        saved &&
        next === null &&
        (lease.kind === "offer" || lease.kind === "loan-active")
      )
        this.queueLoanWatches(lease.applicationId);
      return saved;
    });
  }
  publicJournal(id: string) {
    const records = [];
    for (const e of this.sql.exec(
      "SELECT kind,state FROM events WHERE app=? AND kind!='offer' ORDER BY rowid",
      id,
    )) {
      const state = JSON.parse(String(e.state));
      if (!Array.isArray(state?.confirmed)) continue;
      for (const r of state.confirmed)
        if (
          typeof r?.id === "string" &&
          typeof r.timestamp === "string" &&
          Number.isSafeInteger(r.sequence) &&
          Number.isSafeInteger(r.feeTinybars)
        ) {
          records.push({
            kind: e.kind,
            transactionId: r.id,
            timestamp: r.timestamp,
            sequence: r.sequence,
            feeTinybars: r.feeTinybars,
          });
        }
    }
    return records;
  }
  outcomeNeedsReview(id: string) {
    return (
      Array.from(
        this.sql.exec(
          "SELECT 1 FROM events WHERE app=? AND kind IN ('loan-active','loan-terminal') AND json_extract(state,'$.status')='review-required' LIMIT 1",
          id,
        ),
      ).length > 0
    );
  }
  publicOffer(id: string) {
    const saved = Array.from(
      this.sql.exec(
        "SELECT next,state FROM events WHERE app=? AND kind='offer'",
        id,
      ),
    )[0];
    if (!saved) return undefined;
    const row = JSON.parse(String(saved.state));
    const confirmed = [];
    for (const r of Array.isArray(row?.confirmed) ? row.confirmed : []) {
      if (
        ["sponsor", "offer", "fund"].includes(r?.kind) &&
        typeof r.hash === "string" &&
        /^0x[0-9a-f]{64}$/i.test(r.hash) &&
        typeof r.block === "string" &&
        /^\d+$/.test(r.block)
      ) {
        confirmed.push({ kind: r.kind, hash: r.hash, block: r.block });
      }
    }
    if (saved.next !== null) return { status: "pending", confirmed };
    if (
      row?.status === "funded" &&
      typeof row.offerId === "string" &&
      /^\d+$/.test(row.offerId)
    )
      return { status: "funded", offerId: row.offerId, confirmed };
    return { status: "review-required", confirmed };
  }
  nextEvent() {
    const v = Array.from(
      this.sql.exec("SELECT min(next) AS n FROM events WHERE " + eligibleEvent),
    )[0]?.n;
    return typeof v === "number" ? v : null;
  }
  next() {
    const v = Array.from(this.sql.exec("SELECT min(next) AS n FROM apps"))[0]
      ?.n;
    return typeof v === "number" ? v : null;
  }
}
