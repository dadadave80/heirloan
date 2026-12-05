"use client";

import { useRef, useState, type FormEvent } from "react";
import { encodeEventTopics, encodeFunctionData, formatUnits, getAddress, zeroAddress, type Address } from "viem";
import { heirloanAbi, loanPayerAbi } from "../../generated/heirloan";
import { client, positiveId, product } from "../../lib/borrower";
import { readAddress } from "../../lib/manage";
import { useManageWallet } from "./Wallet";
import styles from "./manage.module.css";

const diamond = { address: product, abi: heirloanAbi } as const;
// Hedera JSON-RPC uses weibars. The loopback Anvil fixture executes Solidity in tinybars.
const rpcPerTinybar =
  process.env.NODE_ENV !== "production" && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.NEXT_PUBLIC_HEIRLOAN_RPC ?? "")
    ? 1n : 10_000_000_000n;
const hbar = (tinybars: bigint) => formatUnits(tinybars, 8) + " HBAR";
type Kind = "offer" | "loan";

async function readRecord(kind: Kind, id: bigint, atBlock?: bigint) {
  if (await client.getChainId() !== 296) throw Error("The RPC is not on Hedera testnet.");
  const block = await client.getBlock(atBlock === undefined ? {} : { blockNumber: atBlock });
  if (kind === "offer") {
    const offer = await client.readContract({
      ...diamond, functionName: "offerTerms", args: [id], blockNumber: block.number,
    });
    if (offer.borrower === zeroAddress) throw Error("This offer was not found.");
    return {
      kind, id, loanId: offer.loanId, expiresAt: offer.expiresAt,
      expired: block.timestamp >= offer.expiresAt, funder: getAddress(offer.funder), reserve: offer.config.reserve,
    } as const;
  }
  const loan = await client.readContract({
    ...diamond, functionName: "loan", args: [id], blockNumber: block.number,
  });
  if (loan.status === 0 || loan.payer === zeroAddress) throw Error("This loan has no schedule payer.");
  const payer = { address: getAddress(loan.payer), abi: loanPayerAbi, blockNumber: block.number } as const;
  const [owner, funder, released, balance] = await Promise.all([
    client.readContract({ ...payer, functionName: "diamond" }),
    client.readContract({ ...payer, functionName: "funder" }),
    client.readContract({ ...payer, functionName: "released" }),
    client.getBalance({ address: payer.address, blockNumber: block.number }),
  ]);
  if (getAddress(owner) !== product || funder === zeroAddress || balance % rpcPerTinybar !== 0n)
    throw Error("The schedule payer could not be verified.");
  return {
    kind, id, payer: payer.address, funder: getAddress(funder), released,
    closed: loan.status === 2 || loan.status === 3, reserve: balance / rpcPerTinybar,
  } as const;
}

type FundingRecord = Awaited<ReturnType<typeof readRecord>>;
function available(record: FundingRecord, account?: Address) {
  if (!account || record.reserve === 0n) return;
  if (record.kind === "loan")
    return record.closed && record.released && record.funder === account ? "withdraw" : undefined;
  if (record.loanId !== 0n) return;
  if (record.expired) return record.funder === account ? "refund" : undefined;
  if (record.funder === zeroAddress) return "fund";
}

function recordStatus(record: FundingRecord, account?: Address) {
  if (record.kind === "loan") {
    if (!record.closed) return "Waiting for the loan to close";
    if (!record.released) return "Waiting for terminal receipt confirmation";
    if (!record.reserve) return "Released with no balance remaining";
    return record.funder !== account ? "Connect the original funder to withdraw this balance." : "Released and available to withdraw";
  }
  if (record.loanId) return "Reserve used by the drawn loan";
  if (record.expired) {
    if (record.funder === zeroAddress) return "Expired with no funding held";
    return record.funder !== account ? "Connect the original funder to refund this offer." : "Expired and eligible for an unused refund";
  }
  if (record.funder !== zeroAddress) return "Funded and available for the borrower to draw";
  return !account ? "Connect a wallet to fund this offer." : "Waiting for schedule funding";
}

export default function Funding({ initialOffer = "" }: { initialOffer?: string }) {
  const { account, busy, send } = useManageWallet();
  const [kind, setKind] = useState<Kind>("offer");
  const [id, setId] = useState(positiveId(initialOffer) ? initialOffer : "");
  const [receiver, setReceiver] = useState("");
  const [record, setRecord] = useState<FundingRecord>();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const action = record && available(record, account);

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || busy) return;
    lock.current = true;
    setError("");
    setRecord(undefined);
    setWaiting(true);
    try {
      if (!positiveId(id.trim())) throw Error("Enter a positive record ID.");
      setRecord(await readRecord(kind, BigInt(id.trim())));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not read the record.");
    } finally {
      lock.current = false;
      setWaiting(false);
    }
  }

  async function transact() {
    if (!record || !action || !account || lock.current || busy) return;
    lock.current = true;
    setError("");
    setWaiting(true);
    try {
      const destination = action === "fund" ? account : readAddress(receiver || account);
      if (action !== "fund" && (destination === product || (record.kind === "loan" && destination === record.payer)))
        throw Error("Choose a refund receiver outside the Diamond and schedule payer.");
      const latest = await readRecord(record.kind, record.id);
      if (
        latest.kind !== record.kind || latest.reserve !== record.reserve ||
        available(latest, account) !== action ||
        (latest.kind === "loan" && record.kind === "loan" && latest.payer !== record.payer)
      ) {
        setRecord(latest);
        throw Error("Funding state changed. Review the refreshed record.");
      }
      const request = record.kind === "loan" ? {
        to: record.payer,
        data: encodeFunctionData({ abi: loanPayerAbi, functionName: "withdrawRefund", args: [destination] }),
        label: "Schedule refund",
        expectedEvent: encodeEventTopics({ abi: loanPayerAbi, eventName: "RefundWithdrawn" })[0]!,
      } : action === "fund" ? {
        data: encodeFunctionData({ abi: heirloanAbi, functionName: "fundSchedule", args: [record.id] }),
        value: record.reserve * rpcPerTinybar,
        label: "Schedule funding",
        expectedEvent: encodeEventTopics({ abi: heirloanAbi, eventName: "ScheduleFunded" })[0]!,
      } : {
        data: encodeFunctionData({ abi: heirloanAbi, functionName: "refundUnusedFunding", args: [record.id, destination] }),
        label: "Unused funding refund",
        expectedEvent: encodeEventTopics({ abi: heirloanAbi, eventName: "UnusedFundingReturned" })[0]!,
      };
      const receipt = await send(request);
      setRecord(undefined);
      setRecord(await readRecord(record.kind, record.id, receipt.blockNumber));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not complete the transaction.");
    } finally {
      lock.current = false;
      setWaiting(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="funding-heading">
      <h2 id="funding-heading">Schedule funding and refunds</h2>
      <form onSubmit={load} className={styles.fields}>
        <label>Record type
          <select value={kind} disabled={waiting || busy} onChange={(event) => {
            setKind(event.target.value === "loan" ? "loan" : "offer");
            setId("");
            setRecord(undefined);
          }}>
            <option value="offer">Offer</option>
            <option value="loan">Drawn loan</option>
          </select>
        </label>
        <label>{kind === "offer" ? "Offer ID" : "Loan ID"}
          <input value={id} required inputMode="numeric" maxLength={78} disabled={waiting || busy} onChange={(event) => {
            setId(event.target.value);
            setRecord(undefined);
          }} />
        </label>
        <button className={styles.secondary} disabled={waiting || busy}>Load record</button>
      </form>
      {waiting && !record && <p role="status">Reading the funding record.</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {record && (
        <>
          <dl className={styles.ledger}>
            <div><dt>{record.kind === "offer" ? "Required reserve" : "Payer balance"}</dt><dd>{hbar(record.reserve)}</dd></div>
            <div><dt>Funder</dt><dd>{record.funder === zeroAddress ? "None" : record.funder}</dd></div>
            {record.kind === "offer"
              ? <div><dt>Offer expires</dt><dd>{new Date(Number(record.expiresAt) * 1000).toUTCString()}</dd></div>
              : <div><dt>Schedule payer</dt><dd>{record.payer}</dd></div>}
          </dl>
          <p role="status" className={styles.hint}>{recordStatus(record, account)}</p>
          {record.kind === "offer" && record.loanId !== 0n && (
            <p><a href={"/borrow/loan/" + record.loanId}>View loan {String(record.loanId)}</a></p>
          )}
          {(record.kind === "loan" || (record.expired && record.funder !== zeroAddress && record.loanId === 0n)) && (
            <label>Refund receiver<input value={receiver} placeholder={account} disabled={waiting || busy} onChange={(event) => setReceiver(event.target.value)} /></label>
          )}
          {record.kind === "loan" || record.loanId === 0n ? (
            <div className={styles.actions}>
              <button className={styles.primary} type="button" disabled={!action || waiting || busy} onClick={transact}>
                {record.kind === "loan" ? "Withdraw schedule refund" : record.expired ? "Refund unused funding" : "Fund schedule"}
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
