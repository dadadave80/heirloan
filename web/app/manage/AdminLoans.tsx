"use client";

import { useState, type FormEvent } from "react";
import { encodeFunctionData, formatUnits, isHash, toEventSelector, zeroHash, type Hash } from "viem";
import { heirloanAbi } from "../../generated/heirloan";
import { positiveId } from "../../lib/borrower";
import { readManagedLoan } from "../../lib/managed-loan";
import { useManageWallet } from "./Wallet";
import styles from "./manage.module.css";

type Loan = Awaited<ReturnType<typeof readManagedLoan>>;
type Evidence = { transactionId: string; digest: Hash; feeTinybars: number };

async function reviewEvidence(state: Loan): Promise<Evidence> {
  const response = await fetch("/api/loans/" + state.id + "/schedule-evidence", {
    cache: "no-store", signal: AbortSignal.timeout(35_000),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error ?? "The native schedule receipt is unavailable.");
  if (result.status === "pending") throw Error("Mirror has not indexed a terminal callback for this schedule.");
  if (
    result.status !== "confirmed" || result.loanId !== String(state.id) ||
    result.payer !== state.payer || result.schedule !== state.schedule ||
    !/^0\.0\.[1-9]\d*-\d{10}-\d{9}$/.test(result.transactionId) ||
    !isHash(result.digest) || result.digest === zeroHash ||
    !Number.isSafeInteger(result.feeTinybars) || result.feeTinybars <= 0
  ) throw Error("Receipt evidence does not match this loan.");
  return { transactionId: result.transactionId, digest: result.digest, feeTinybars: result.feeTinybars };
}

function deadline(seconds: bigint) {
  if (seconds > 8_640_000_000_000n) return seconds.toString() + " Unix seconds";
  return new Date(Number(seconds) * 1000).toISOString().replace("T", " ").replace(".000Z", " UTC");
}

export default function AdminLoans({ initialLoan = "" }: { initialLoan?: string }) {
  const { account, busy, send } = useManageWallet();
  const [input, setInput] = useState(positiveId(initialLoan) ? initialLoan : "");
  const [state, setState] = useState<Loan>();
  const [evidence, setEvidence] = useState<Evidence>();
  const [reviewed, setReviewed] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const current = state?.account === account ? state : undefined;
  const admin = current?.admin === true;

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working || busy) return;
    setWorking(true);
    setError("");
    setState(undefined);
    setEvidence(undefined);
    setReviewed(false);
    try {
      if (!positiveId(input.trim())) throw Error("Enter a valid loan ID.");
      setState(await readManagedLoan(BigInt(input.trim()), account));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The loan record could not be loaded.");
    } finally {
      setWorking(false);
    }
  }

  async function review() {
    if (!account || !current?.attestable || !admin || working || busy) return;
    setWorking(true);
    setError("");
    setReviewed(false);
    setEvidence(undefined);
    try {
      setEvidence(await reviewEvidence(current));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Terminal receipt review failed.");
    } finally {
      setWorking(false);
    }
  }

  async function execute(action: "finalize" | "confirm") {
    if (!account || !current || working || busy) return;
    setWorking(true);
    setError("");
    try {
      const next = await readManagedLoan(current.id, account);
      if (action === "finalize" && (!current.overdue || !next.overdue)) {
        setState(next);
        throw Error("Only an active loan at or past its chain deadline can be finalized.");
      }
      if (action === "confirm") {
        if (!evidence || !reviewed || !next.admin || !next.attestable)
          throw Error("Confirmation requires a default admin and a reviewed terminal receipt.");
        const latest = await reviewEvidence(next);
        if (latest.digest !== evidence.digest || latest.transactionId !== evidence.transactionId ||
          next.payer !== current.payer || next.schedule !== current.schedule) {
          setEvidence(undefined);
          setReviewed(false);
          setState(next);
          throw Error("The receipt or schedule changed. Review the current evidence before confirming.");
        }
      }
      const receipt = await send(action === "finalize" ? {
        data: encodeFunctionData({ abi: heirloanAbi, functionName: "finalize", args: [next.id] }),
        label: "Finalize overdue loan",
        expectedEvent: toEventSelector("Defaulted(uint256,address,uint256)"),
      } : {
        data: encodeFunctionData({
          abi: heirloanAbi, functionName: "confirmTerminalReceipt", args: [next.id, evidence!.digest],
        }),
        label: "Terminal attestation",
        expectedEvent: toEventSelector("TerminalReceiptConfirmed(uint256,address,bytes32)"),
      });
      setState(await readManagedLoan(next.id, account, receipt.blockNumber));
      setEvidence(undefined);
      setReviewed(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The loan transaction failed.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="admin-loan-heading">
      <h2 id="admin-loan-heading">Loan settlement</h2>
      <form onSubmit={load} className={styles.fields}>
        <label>Loan ID<input value={input} maxLength={78} inputMode="numeric" required disabled={busy || working} onChange={(event) => {
          setInput(event.target.value);
          setState(undefined);
          setEvidence(undefined);
        }} /></label>
        <div className={styles.actions}>
          <button className={styles.secondary} disabled={busy || working}>Load loan</button>
        </div>
      </form>
      {working && !current && <p role="status">Reading the loan.</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {current && (
        <>
          <dl className={styles.ledger}>
            <div><dt>Loan</dt><dd>Loan {String(current.id)}</dd></div>
            <div><dt>Status</dt><dd>{current.loan.status === 1 ? current.overdue ? "Overdue" : "Active" : current.loan.status === 2 ? "Repaid" : "Defaulted"}</dd></div>
            <div><dt>Repayment deadline</dt><dd>{deadline(current.loan.due)}</dd></div>
            <div><dt>Schedule payer</dt><dd>{current.payer}</dd></div>
            <div><dt>Original funder</dt><dd>{current.funder}</dd></div>
            <div><dt>Schedule expiry</dt><dd>{deadline(current.expiry)}</dd></div>
            <div><dt>Payer status</dt><dd>{current.released ? "Released" : "Held"}</dd></div>
          </dl>
          <p className={styles.hint}>Any wallet can finalize an overdue loan. Finalization applies the default loss to its credit path.</p>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={() => execute("finalize")}
              disabled={!account || busy || working || !current.overdue}>Finalize overdue loan</button>
            <button type="button" className={styles.secondary} onClick={review}
              disabled={!admin || busy || working || !current.attestable}>Review terminal receipt</button>
          </div>
          {!current.released && <p className={styles.hint}>
            {!admin ? "Only a default admin can attest the terminal receipt."
              : !current.attestable ? "The loan must be closed and the native schedule must expire before attestation."
                : "Review the verified Mirror receipt before releasing the original funder’s schedule balance."}
          </p>}
          {evidence && (
            <>
              <dl className={styles.ledger}>
                <div><dt>Native transaction</dt><dd><a href={"https://hashscan.io/testnet/transaction/" + evidence.transactionId}>{evidence.transactionId}</a></dd></div>
                <div><dt>Receipt digest</dt><dd>{evidence.digest}</dd></div>
                <div><dt>Charged fee</dt><dd>{formatUnits(BigInt(evidence.feeTinybars), 8)} HBAR</dd></div>
              </dl>
              <label>
                <input type="checkbox"
                  checked={reviewed} disabled={busy || working} onChange={(event) => setReviewed(event.target.checked)} />
                I reviewed this terminal receipt
              </label>
              <button type="button" className={styles.primary} onClick={() => execute("confirm")}
                disabled={!reviewed || busy || working}>Confirm terminal receipt</button>
            </>
          )}
        </>
      )}
    </section>
  );
}
