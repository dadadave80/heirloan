import type { CSSProperties } from "react";
import { readTree, usdc } from "../lib/tree";

export const dynamic = "force-dynamic";
const explorer = "https://hashscan.io/testnet";

function Amount({ label, value }: { label: string; value: bigint }) {
  return <div><dt>{label}</dt><dd>{usdc(value)} <small>USDC</small></dd></div>;
}

export default async function Home() {
  const snapshot = await readTree().catch(() => null);
  return <div className="page">
    <header><a className="wordmark" href="/" aria-label="Heirloan home">Heirloan</a><nav aria-label="Main"><a href="/" aria-current="page">Credit tree</a><a href="/books">Books</a><a href="/apply">Apply</a><a href="/manage">Manage</a></nav><span>Hedera testnet</span></header>
    <main id="main" tabIndex={-1}>
    <section className="intro"><h1>Credit tree</h1><p>Follow each sponsor’s delegation from the seed deposit to the borrower. <a href="/names">Browse ENS names</a>.</p><p><a href="/conservation">Replay the twenty-account delegation</a> · <a href="/loss/1796460916.029176208">Replay the depth-eight default</a></p></section>
    {!snapshot ? <section aria-label="Network status"><h2>Credit data is unavailable</h2><p>The network could not confirm a consistent snapshot. <a href="/">Retry</a> or <a href={explorer}>check HashScan</a>.</p></section> : <>
      <div className="meta"><span>Verified at block <a href={explorer + "/block/" + snapshot.blockNumber}>{snapshot.blockNumber.toString()}</a></span><a href={explorer + "/contract/" + snapshot.address}>View contract ↗</a></div>
      <dl className="summary">
        <Amount label="Seed capital" value={snapshot.totals[0]} />
        <Amount label="Earned credit" value={snapshot.totals[1]} />
        <Amount label="Outstanding loans" value={snapshot.totals[2]} />
      </dl>
      <h2>Sponsorships</h2>
      {snapshot.rows.length === 0 ? <p>No seed has been registered at this block.</p> : <ul className="register">{snapshot.rows.map(row => <li key={row.address} id={`account-${row.address.toLowerCase()}`} tabIndex={-1} style={{ "--depth": row.depth } as CSSProperties}>
        <div className="identity"><span>{row.depth ? "Sponsored account" : "Seed account"}</span><a href={explorer + "/account/" + row.address}>{row.address}</a><a href={"/history/" + row.address}>View loan history</a>{row.activeLoan>0n&&<a href={"/borrow/loan/"+row.activeLoan}>Manage active loan {String(row.activeLoan)}</a>}{row.depth > 0 && <small>Sponsored by <a href={explorer + "/account/" + row.parent}>{row.parent}</a></small>}</div>
        <dl className="amounts">
          <Amount label="Delegated out" value={row.outgoing} />
          <Amount label="Credit limit" value={row.limit} />
          <Amount label="Debt" value={row.debt} />
          <Amount label="Available" value={row.limit - row.debt} />
        </dl>
      </li>)}</ul>}
    </>}
    </main>
    <footer>Unaudited · Testnet USDC only <a href="/borrow">Find an offer or loan</a> <a href="/status">Deployment status</a> <a href="https://github.com/dadadave80/heirloan">Source and receipts ↗</a></footer>
  </div>;
}
