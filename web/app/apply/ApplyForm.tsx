"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatUnits } from "viem";
import {
  createPayment,
  getApplicationStatus,
  prepareApplication,
  submitPayment,
  type ApplicationStatus,
  type PreparedApplication,
} from "../../lib/application-browser";
import styles from "./apply.module.css";

const applicationId = /^0x[0-9a-f]{64}$/;
const statusLink = (id: string) => "/apply?id=" + id + "#application-status";
const amount = (units: string | number) => formatUnits(BigInt(units), 6) + " test USDC";
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "The application service is unavailable. Try again.";

const statusLabels: Record<ApplicationStatus["status"], string> = {
  unpaid: "Awaiting payment",
  settling: "Confirming payment",
  underwriting: "Underwriting in progress",
  "risk-preparation": "Underwriting in progress",
  "risk-settling": "Underwriting in progress",
  "risk-observation": "Underwriting in progress",
  decided: "Decision available",
  expired: "Application expired",
  "review-required": "Review required",
};

export default function ApplyForm({ initialId }: { initialId: string }) {
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState<"quote" | "pay">();
  const [review, setReview] = useState<Pick<PreparedApplication, "application" | "terms">>();
  const [hasProof, setHasProof] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [lookup, setLookup] = useState(initialId);
  const [watch, setWatch] = useState({ id: initialId, attempt: 0 });
  const [reading, setReading] = useState(Boolean(initialId));
  const [statusError, setStatusError] = useState("");
  const [status, setStatus] = useState<ApplicationStatus>();
  const signer = useRef<PreparedApplication | null>(null);
  const proof = useRef<Awaited<ReturnType<typeof createPayment>> | null>(null);
  const locked = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const principalInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const payHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (review) payHeading.current?.focus();
  }, [review]);

  useEffect(() => {
    if (!watch.id) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await getApplicationStatus(watch.id);
        if (disposed) return;
        setStatus(result ?? undefined);
        setStatusError(result ? "" : "Application not found. Check the ID and try again.");
        if (result && (
          ["settling", "underwriting", "risk-preparation", "risk-settling", "risk-observation"].includes(result.status) ||
          result.offer?.status === "pending"
        )) timer = setTimeout(read, 2500);
      } catch (error) {
        if (!disposed) setStatusError(errorText(error));
      } finally {
        if (!disposed) setReading(false);
      }
    }
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [watch]);

  function remember(id: string) {
    setLookup(id);
    window.history.replaceState(null, "", statusLink(id));
  }

  function track(id: string, result?: ApplicationStatus) {
    remember(id);
    setStatus(result);
    setStatusError("");
    setReading(!result);
    setWatch((previous) => ({ id, attempt: previous.attempt + 1 }));
  }

  async function quote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileInput.current?.files?.[0];
    const password = passwordInput.current;
    if (!ready || locked.current || review || !file || !password) return;
    locked.current = true;
    setWorking("quote");
    setQuoteError("");
    try {
      const secret = password.value;
      password.value = "";
      const draft = await prepareApplication(
        nameInput.current!.value,
        principalInput.current!.value,
        file,
        secret,
      );
      signer.current = draft;
      fileInput.current!.value = "";
      setReview({ application: draft.application, terms: draft.terms });
      track(draft.application.id);
    } catch (error) {
      setQuoteError(errorText(error));
    } finally {
      locked.current = false;
      setWorking(undefined);
    }
  }

  async function pay() {
    if (locked.current || !review) return;
    locked.current = true;
    setWorking("pay");
    setPaymentError("");
    const { application } = review;
    try {
      const current = await getApplicationStatus(application.id);
      if (!current) throw Error("Application status is unavailable. Check the ID before paying.");
      if (current.status !== "unpaid") {
        signer.current = null;
        proof.current = null;
        setHasProof(false);
        setReview(undefined);
        track(application.id, current);
        return;
      }
      if (!proof.current) {
        if (!signer.current) throw Error("The local signer is unavailable. Check application status.");
        proof.current = await createPayment(signer.current);
        signer.current = null;
        setHasProof(true);
      }
      if (proof.current.expires <= Math.floor(Date.now() / 1000))
        throw Error("This signed payment expired. Check the application status before starting another application.");
      const result = await submitPayment(application, proof.current.proof);
      proof.current = null;
      setHasProof(false);
      setReview(undefined);
      track(application.id, result);
    } catch (error) {
      setPaymentError(errorText(error));
      track(application.id);
    } finally {
      locked.current = false;
      setWorking(undefined);
    }
  }

  function lookupStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = lookup.trim().toLowerCase();
    if (!applicationId.test(id)) {
      setStatusError("Enter the full application ID beginning with 0x.");
      return;
    }
    track(id);
  }

  const submitted = status?.applicationId === review?.application.id &&
    status?.status !== undefined && status.status !== "unpaid";
  const expiry = proof.current?.expires ?? review?.application.expiry ?? 0;
  const expired = expiry > 0 && expiry <= Math.floor(Date.now() / 1000);
  const canStartOver = review && (!hasProof || expired || submitted);

  return (
    <div className={styles.workspace}>
      <div>
        <section className={styles.panel} aria-labelledby="consent-heading">
          <h2 id="consent-heading">1. Sponsorship consent and quote</h2>
          <form onSubmit={quote}>
            <fieldset disabled={!ready || Boolean(working) || Boolean(review)}>
              <div className={styles.fields}>
                <label>ENS name<input ref={nameInput} placeholder="agent.eth" maxLength={255} autoComplete="off" spellCheck={false} required /></label>
                <label>Requested amount (test USDC)<input ref={principalInput} inputMode="decimal" placeholder="0.010000" maxLength={8} required /></label>
              </div>
              <label>Encrypted testnet keystore<input ref={fileInput} type="file" accept=".json,application/json" aria-describedby="keystore-help" required /></label>
              <p id="keystore-help" className={styles.hint}>Use the keystore for the agent’s ENS-bound Hedera account. The file and password stay in this browser.</p>
              <label>Keystore password<input ref={passwordInput} type="password" autoComplete="off" required /></label>
              <button className={styles.sign} type="submit">
                {working === "quote" ? "Signing consent and checking quote…" : "Sign consent and review fee"}
              </button>
            </fieldset>
            {quoteError && <p className={styles.error} role="alert">{quoteError}</p>}
          </form>
        </section>
        <section className={styles.panel} aria-labelledby="payment-heading">
          <h2 id="payment-heading" tabIndex={-1} ref={payHeading}>2. Pay x402 assessment fee</h2>
          {review ? (
            <>
              <dl className={styles.ledger}>
                <div><dt>Requested principal</dt><dd>{amount(review.application.principal)}</dd></div>
                <div><dt>Verified recipient</dt><dd>{review.terms.payTo}</dd></div>
                <div><dt>Assessment fee</dt><dd>{amount(review.terms.amount)}</dd></div>
              </dl>
              <p className={styles.hint}>Sponsorship consent signed for {review.application.name}.</p>
              <p><a
                href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(review.application))}
                download={"heirloan-consent-" + review.application.id + ".json"}
              >Download signed consent JSON</a> to give to your verified sponsor.</p>
              <button className={styles.pay} type="button" disabled={Boolean(working) || expired || submitted} onClick={pay}>
                {working === "pay" ? "Submitting x402 payment…" : hasProof ? "Retry same payment" : "Pay " + amount(review.terms.amount)}
              </button>
              {canStartOver && !working && (
                <button className={styles.textButton} type="button" onClick={() => {
                  signer.current = null;
                  proof.current = null;
                  setReview(undefined);
                  setHasProof(false);
                  setPaymentError("");
                }}>Start another application</button>
              )}
              {expired && <p className={styles.hint}>The payment or consent expired. Check the application status before starting again.</p>}
              {submitted && <p className={styles.hint}>The service already has this application. Follow its status.</p>}
            </>
          ) : <p className={styles.hint}>{status?.receipt ? "Payment confirmed. Follow the application status." : status?.status === "settling" ? "Payment is being confirmed. Follow the application status." : "Sign consent and review the fee before paying."}</p>}
          {paymentError && <p className={styles.error} role="alert">{paymentError}</p>}
        </section>
      </div>
      <aside id="application-status" aria-label="Application status and results">
        <section className={styles.lookup} aria-labelledby="lookup-heading">
          <h2 id="lookup-heading">Application status</h2>
          <form onSubmit={lookupStatus}>
            <label>Application ID<input className={styles.idInput} value={lookup} onChange={(event) => setLookup(event.target.value)} autoComplete="off" spellCheck={false} maxLength={66} required /></label>
            <button type="submit" disabled={!ready || reading || Boolean(working)}>Check status</button>
          </form>
          {watch.id && <a href={statusLink(watch.id)}>Permanent status link</a>}
        </section>
        <section className={styles.panel} aria-labelledby="result-heading">
          <h2 id="result-heading">Receipt and underwriting</h2>
          <div aria-live="polite" aria-atomic="true">
            {reading && <p>Checking application status…</p>}
            {statusError && <p className={styles.error}>{statusError}</p>}
            {status ? (
              <>
                <p className={styles.state}>{statusLabels[status.status]}</p>
                <dl className={styles.ledger}>
                  <div><dt>Agent</dt><dd>{status.name}</dd></div>
                  {status.receipt && (
                    <div><dt>Payment receipt</dt><dd><a href={"https://hashscan.io/testnet/transaction/" + status.receipt.transactionId}>View confirmed payment receipt</a></dd></div>
                  )}
                  {status.decision && (
                    <div><dt>Decision</dt><dd>{status.decision.action === "lend" ? "Approved for an offer" : status.decision.action === "decline" ? "Declined" : "Underwriting in progress"}</dd></div>
                  )}
                </dl>
                {status.decision?.reason && <p>{status.decision.reason}</p>}
                {status.offer?.status === "funded" && status.offer.offerId &&
                  <p><a href={"/borrow/offer/" + status.offer.offerId}>View funded offer {status.offer.offerId}</a></p>}
                {status.offer?.status === "pending" && <p>Preparing the offer.</p>}
                {status.offer?.status === "review-required" && <p>The offer needs review.</p>}
                {status.note && <p>{status.note}</p>}
              </>
            ) : !reading && !statusError && <p className={styles.hint}>Look up an application to see its receipt and decision.</p>}
          </div>
        </section>
      </aside>
    </div>
  );
}
