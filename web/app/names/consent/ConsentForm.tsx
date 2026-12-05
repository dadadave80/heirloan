"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { consentData } from "../../../../agent/src/identity/records";
import { unlockTestnetKeystore } from "../../../lib/browser-keystore";
import {
  getNameAssignment,
  nameConsentDays,
  submitNameConsent,
  type NameAssignment,
} from "../../../lib/name-consent";
import styles from "../../apply/apply.module.css";

type Review = NameAssignment & { name: string; expiresAt: bigint };
type Action = "lookup" | "submit" | "status";
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "The name register is temporarily unavailable.";

export default function ConsentForm({ initialAccount }: { initialAccount?: Address }) {
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState<Action | undefined>(initialAccount ? "status" : undefined);
  const [review, setReview] = useState<Review>();
  const [assignment, setAssignment] = useState<NameAssignment>();
  const [accountInput, setAccountInput] = useState<string>(initialAccount ?? "");
  const [submittedAccount, setSubmittedAccount] = useState<Address>();
  const [error, setError] = useState<{ message: string; section: "consent" | "status" }>();
  const signer = useRef<PrivateKeyAccount | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const active = useRef(false);

  useEffect(() => {
    let current = true;
    setReady(true);
    if (initialAccount) {
      active.current = true;
      void getNameAssignment(initialAccount).then(
        (result) => { if (current) setAssignment(result); },
        (cause) => { if (current) setError({ message: errorText(cause), section: "status" }); },
      ).finally(() => {
        if (!current) return;
        active.current = false;
        setWorking(undefined);
      });
    }
    return () => { current = false; };
  }, [initialAccount]);

  useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  function remember(account: Address) {
    setAccountInput(account);
    window.history.replaceState(null, "", "/names/consent?account=" + account);
  }

  function begin(action: Action) {
    if (!ready || active.current) return false;
    active.current = true;
    setWorking(action);
    setError(undefined);
    return true;
  }

  function finish() {
    active.current = false;
    setWorking(undefined);
  }

  function clearReview() {
    signer.current = null;
    setReview(undefined);
  }

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selected = file.current?.files?.[0];
    const input = password.current;
    if (!selected || !input || !begin("lookup")) return;
    setSubmittedAccount(undefined);
    try {
      const secret = input.value;
      input.value = "";
      const account = await unlockTestnetKeystore(selected, secret);
      if (initialAccount && initialAccount !== account.address)
        throw Error("The keystore differs from the Hedera account selected in the name register.");
      const assigned = await getNameAssignment(account.address);
      remember(assigned.account);
      setAssignment(assigned);
      if (assigned.status === "inactive")
        throw Error("This delegation is inactive. A live delegation is required for name consent.");
      if (!assigned.name)
        throw Error("The name register has not assigned a name yet. Check verification again later.");
      signer.current = account;
      setReview({
        ...assigned,
        name: assigned.name,
        expiresAt: BigInt(Math.floor(Date.now() / 1000) + nameConsentDays * 86_400),
      });
      file.current!.value = "";
    } catch (cause) {
      setError({ message: errorText(cause), section: "consent" });
    } finally {
      finish();
    }
  }

  async function sign() {
    const account = signer.current;
    if (!review || !account || !begin("submit")) return;
    try {
      const latest = await getNameAssignment(account.address);
      setAssignment(latest);
      if (latest.name !== review.name || latest.parent !== review.parent || latest.status === "inactive" ||
          review.expiresAt <= BigInt(Math.floor(Date.now() / 1000))) {
        clearReview();
        throw Error("The assignment or consent window changed. Find the assigned name again before signing.");
      }
      const signature = await account.signTypedData(consentData(review.name, account.address, review.expiresAt));
      clearReview();
      setAssignment(undefined);
      await submitNameConsent({
        name: review.name,
        account: account.address,
        expiresAt: String(review.expiresAt),
        signature,
      });
      remember(account.address);
      setSubmittedAccount(account.address);
      setAssignment({ ...latest, status: "pending", detail: undefined });
    } catch (cause) {
      setError({ message: errorText(cause), section: "consent" });
    } finally {
      finish();
    }
  }

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!begin("status")) return;
    try {
      const input = accountInput.trim();
      if (!isAddress(input) || getAddress(input) === zeroAddress)
        throw Error("Enter a valid nonzero Hedera EVM address.");
      const account = getAddress(input);
      if (review && review.account !== account) clearReview();
      setAssignment(undefined);
      const assigned = await getNameAssignment(account);
      setAssignment(assigned);
      remember(assigned.account);
    } catch (cause) {
      setError({ message: errorText(cause), section: "status" });
    } finally {
      finish();
    }
  }

  return (
    <div className={styles.workspace}>
      <section className={styles.panel} aria-labelledby="name-lookup-heading">
        <h2 id="name-lookup-heading">Find your assigned name</h2>
        {!review ? (
          <form onSubmit={lookup}>
            <fieldset disabled={!ready || Boolean(working)}>
              <label>Encrypted testnet keystore<input ref={file} type="file" accept=".json,application/json" aria-describedby="name-keystore-help" required /></label>
              <p id="name-keystore-help" className={styles.hint}>Use the delegated account’s keystore. Its file and password stay in this browser.</p>
              <label>Keystore password<input ref={password} type="password" autoComplete="off" required /></label>
              <button className={styles.sign} type="submit">{working === "lookup" ? "Finding assigned name…" : "Find assigned name"}</button>
            </fieldset>
          </form>
        ) : (
          <>
            <h3 tabIndex={-1} ref={reviewHeading}>Review {nameConsentDays}-day consent</h3>
            <dl className={styles.ledger}>
              <div><dt>Assigned nested name</dt><dd>{review.name}</dd></div>
              <div><dt>Hedera operating account</dt><dd>{review.account}</dd></div>
              <div><dt>Sponsor</dt><dd>{review.parent}</dd></div>
              <div><dt>Consent expires</dt><dd><time dateTime={new Date(Number(review.expiresAt) * 1000).toISOString()}>{new Date(Number(review.expiresAt) * 1000).toUTCString()}</time></dd></div>
            </dl>
            <p className={styles.hint}>Signing authorizes this nested name to identify the account above.</p>
            <button className={styles.sign} type="button" disabled={Boolean(working)} onClick={sign}>
              {working === "submit" ? "Submitting consent…" : "Sign and submit consent"}
            </button>
            <button className={styles.textButton} type="button" disabled={Boolean(working)} onClick={clearReview}>Use a different keystore</button>
          </>
        )}
        {error?.section === "consent" && <p className={styles.error} role="alert">{error.message}</p>}
      </section>
      <aside className={styles.lookup} aria-labelledby="name-status-heading">
        <h2 id="name-status-heading">Verification status</h2>
        <form onSubmit={check}>
          <label>Hedera EVM address<input className={styles.idInput} value={accountInput} onChange={(event) => setAccountInput(event.target.value)} maxLength={42} autoComplete="off" spellCheck={false} required /></label>
          <button type="submit" disabled={!ready || Boolean(working)}>Check verification</button>
        </form>
        {error?.section === "status" && <p className={styles.error} role="alert">{error.message}</p>}
        <div aria-live="polite">
          {working === "status" && <p>Checking the name register…</p>}
          {assignment && (
            <>
              <dl className={styles.ledger}>
                <div><dt>Assigned name</dt><dd>{assignment.name ?? "Waiting for a name"}</dd></div>
              </dl>
              {assignment.status === "succeeded" && assignment.name ? (
                <>
                  <p className={styles.state}>Nested name verified</p>
                  <a href={"/names?account=" + assignment.account + "#identity"}>View verified name record</a>
                </>
              ) : assignment.status === "inactive" ? (
                <p>This delegation is inactive.</p>
              ) : assignment.status === "failed" ? (
                <p>Verification could not be confirmed. Check again later.</p>
              ) : submittedAccount === assignment.account ? (
                <p>Consent submitted. Waiting for verification.</p>
              ) : (
                <p>Verification is pending.</p>
              )}
              {assignment.detail && <p className={styles.hint}>{assignment.detail}</p>}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
