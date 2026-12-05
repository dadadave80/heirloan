"use client";
import { useEffect, useRef, useState } from "react";
import {
  getAddress,
  isHash,
  type Address,
  type EIP1193Provider,
  type Hash,
} from "viem";
import {
  actionFor,
  client,
  readTerms,
  receiptOutcome,
  requireWallet,
  submit,
  type Action,
  type Terms,
} from "../../../../lib/borrower";
import { formatUnits } from "viem";
type Injected = EIP1193Provider & {
  on?: (event: string, fn: () => void) => void;
  removeListener?: (event: string, fn: () => void) => void;
};
function provider() {
  return (window as Window & { ethereum?: Injected }).ethereum;
}
const amount = (x: bigint) => formatUnits(x, 6) + " test USDC";
type Tracked = { action: Action; hash: Hash };
export default function Controls({ initial }: { initial: Terms }) {
  const [terms, setTerms] = useState(initial),
    [account, setAccount] = useState<Address>(),
    [chain, setChain] = useState("0x0"),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [pending, setPending] = useState<Tracked>(),
    [last, setLast] = useState<Hash>(),
    [drawn, setDrawn] = useState<bigint>();
  const lock = useRef(false);
  const key =
    "heirloan:296:" + terms.kind + ":" + terms.id + ":" + terms.borrower;
  async function refresh() {
    const next = await readTerms(initial.kind, initial.id);
    if (!next) throw Error("This record is unavailable.");
    setTerms(next);
  }
  async function identify(p: Injected) {
    const [accounts, currentChain] = await Promise.all([
      p.request({ method: "eth_accounts" }),
      p.request({ method: "eth_chainId" }),
    ]);
    setAccount(accounts[0] ? getAddress(accounts[0]) : undefined);
    setChain(currentChain);
  }
  useEffect(() => {
    const p = provider();
    const change = () => {
      setAccount(undefined);
      setChain("0x0");
      if (p)
        void identify(p).catch(() =>
          setMessage("Wallet details are unavailable."),
        );
    };
    change();
    p?.on?.("accountsChanged", change);
    p?.on?.("chainChanged", change);
    try {
      const text = localStorage.getItem(key);
      if (text) {
        const saved = JSON.parse(text) as Tracked;
        if (
          isHash(saved.hash) &&
          ["draw", "approve", "repay"].includes(saved.action)
        )
          setPending(saved);
      }
    } catch {
      setMessage("Browser storage is unavailable.");
    }
    return () => {
      p?.removeListener?.("accountsChanged", change);
      p?.removeListener?.("chainChanged", change);
    };
  }, [key]);
  useEffect(() => {
    if (!pending) return;
    let current = true;
    (async () => {
      const r = await client.waitForTransactionReceipt({
        hash: pending.hash,
        timeout: 75000,
      });
      if (!current) return;
      if (r.status === "reverted") {
        localStorage.removeItem(key);
        setLast(pending.hash);
        setPending(undefined);
        await refresh();
        throw Error(
          "Transaction reverted. Review the receipt before retrying.",
        );
      }
      const result = receiptOutcome(r, initial, pending.action);
      await refresh();
      if (!current) return;
      localStorage.removeItem(key);
      setLast(pending.hash);
      setPending(undefined);
      if (pending.action === "draw") setDrawn(result.loanId);
      setMessage(
        pending.action === "approve"
          ? "Exact repayment approval confirmed."
          : pending.action === "draw"
            ? "Draw confirmed."
            : "Repayment confirmed.",
      );
    })().catch((e) => {
      if (current)
        setMessage(
          e instanceof Error && e.message.length < 130
            ? e.message
            : "Receipt verification is pending. Refresh this page to check the recorded hash.",
        );
    });
    return () => {
      current = false;
    };
  }, [pending, key, initial]);
  const action = actionFor(terms),
    padded = terms.principal + terms.premium;
  const same = account === terms.borrower,
    network = chain === "0x128";
  async function run(mode: "connect" | "switch" | "refresh" | Action) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (mode === "refresh") {
        await refresh();
        return;
      }
      const p = provider();
      if (!p) throw Error("Open this page in a browser with an EVM wallet.");
      if (mode === "connect") {
        await p.request({ method: "eth_requestAccounts" });
        await identify(p);
        return;
      }
      if (mode === "switch") {
        await p.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0x128" }],
        });
        await identify(p);
        return;
      }
      requireWallet(chain, account ? [account] : [], terms.borrower);
      if (pending || localStorage.getItem(key))
        throw Error("Check the saved transaction receipt first.");
      const hash = await submit(p, terms, mode);
      const tracked = { action: mode, hash };
      setPending(tracked);
      setLast(hash);
      localStorage.setItem(key, JSON.stringify(tracked));
    } catch (e) {
      setMessage(
        e instanceof Error && e.message.length < 180
          ? e.message
          : "Wallet request did not complete. Check wallet activity and refresh the verified terms.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const related = drawn ?? terms.linkedLoan;
  return (
    <>
      <section aria-label="Verified terms">
        <p className="meta">
          {terms.state} · Verified at{" "}
          <a href={"https://hashscan.io/testnet/block/" + terms.block}>
            block {String(terms.block)}
          </a>
        </p>
        <dl className="book-facts">
          <div>
            <dt>Principal</dt>
            <dd>{amount(terms.principal)}</dd>
          </div>
          <div>
            <dt>Total premium</dt>
            <dd>{amount(terms.premium)}</dd>
          </div>
          <div>
            <dt>Total repayment</dt>
            <dd>{amount(padded)}</dd>
          </div>
          <div>
            <dt>
              {terms.kind === "offer" ? "Offer expires" : "Repayment due"}
            </dt>
            <dd>{new Date(Number(terms.deadline) * 1000).toUTCString()}</dd>
          </div>
          {terms.kind === "offer" && (
            <div>
              <dt>Loan term</dt>
              <dd>{String(terms.term / 60n)} minutes</dd>
            </div>
          )}
        </dl>
        <p className="identity">
          Borrower <a href={"/history/" + terms.borrower}>{terms.borrower}</a>
        </p>
        <p className="identity">
          Sponsor <a href={"/history/" + terms.sponsor}>{terms.sponsor}</a>
        </p>
        {terms.kind === "loan" && (
          <dl className="book-facts">
            <div>
              <dt>Sponsor share of premium</dt>
              <dd>{amount(terms.delegation)}</dd>
            </div>
            <div>
              <dt>Treasury share of premium</dt>
              <dd>{amount(terms.protocol - terms.protocol / 2n)}</dd>
            </div>
            <div>
              <dt>
                {terms.state === "Repaid"
                  ? "Earned borrowing capacity"
                  : "Borrowing capacity earned if repaid"}
              </dt>
              <dd>{formatUnits(terms.protocol / 2n, 6)} credit units</dd>
            </div>
          </dl>
        )}
        {related > 0n && (
          <p>
            <a href={"/borrow/loan/" + related}>View loan {String(related)}</a>
          </p>
        )}
      </section>
      <section aria-label="Borrower actions" className="borrower-actions">
        {terms.kind === "loan" && terms.state === "Active" && (
          <p>
            Borrower balance {amount(terms.balance)} · Current approval{" "}
            {amount(terms.allowance)}.{" "}
            {terms.balance < padded
              ? "The borrower needs enough test USDC to cover the full repayment."
              : null}
          </p>
        )}
        {action && (
          <>
            {!account ? (
              <button
                disabled={busy || !!pending}
                onClick={() => run("connect")}
              >
                Connect borrower wallet
              </button>
            ) : !network ? (
              <button
                disabled={busy || !!pending}
                onClick={() => run("switch")}
              >
                Switch to Hedera testnet
              </button>
            ) : !same ? (
              <p role="status">
                Select the borrower address in your wallet to continue.
              </p>
            ) : (
              <button disabled={busy || !!pending} onClick={() => run(action)}>
                {action === "draw"
                  ? "Draw " + amount(terms.principal)
                  : action === "approve"
                    ? "Approve exactly " + amount(padded)
                    : "Repay " + amount(padded)}
              </button>
            )}
          </>
        )}
        <button disabled={busy} onClick={() => run("refresh")}>
          Refresh terms
        </button>
        {pending && (
          <p>
            Waiting for the transaction receipt.{" "}
            <a href={"https://hashscan.io/testnet/transaction/" + pending.hash}>
              View transaction
            </a>
          </p>
        )}
        {last && !pending && (
          <p>
            <a href={"https://hashscan.io/testnet/transaction/" + last}>
              View transaction receipt
            </a>
          </p>
        )}
        <p role="status" aria-live="polite">
          {message}
        </p>
      </section>
    </>
  );
}
