import type { CSSProperties } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { readAgentIdentity } from "../../../agent/src/identity/live";
import { seedName } from "../../../agent/src/identity/service";

export const dynamic = "force-dynamic";
const seed = getAddress("0x27948195325941D2Cb528c075338335EdF02c79C");
type Edge = {
  account: Address;
  parent: Address;
  name: string | null;
  detail: string;
  source: string;
  status: string;
  lastTx: string | null;
  ensBlock: string | null;
  hederaBlock: string | null;
};
type Status = {
  cursor: string | null;
  complete: boolean;
  next: string | null;
  edges: Edge[];
};
const origin = "https://agent.heirloan.workers.dev/name-sync";
async function load<T>(path = ""): Promise<T> {
  const response = await fetch(origin + path, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error("Name synchronizer unavailable");
  return response.json() as Promise<T>;
}
function rowName(entries: Edge[], account: Address) {
  return account === seed
    ? seedName
    : (entries.find((e) => e.account === account)?.name ?? account);
}
const link = (account: Address) => "/names?account=" + account + "#identity";
function Retry() {
  return (
    <p role="status">
      The name synchronizer could not confirm its latest Hedera cursor.{" "}
      <a href="/names">Retry name lookup</a>.
    </p>
  );
}
async function Register({
  selected,
  after,
}: {
  selected: string | undefined;
  after: string | undefined;
}) {
  let info: Status;
  try {
    info = await load(after ? "?after=" + encodeURIComponent(after) : "");
    if (!Array.isArray(info.edges)) throw Error("Invalid status");
  } catch {
    return <Retry />;
  }
  const picked = selected && isAddress(selected) ? getAddress(selected) : null;
  let selectedRow = picked
    ? info.edges.find((e) => e.account === picked)
    : undefined;
  if (picked && picked !== seed && !selectedRow) {
    try {
      selectedRow = await load<Edge>("/" + picked);
    } catch {}
  }
  const name = picked === seed ? seedName : selectedRow?.name;
  let identity = null;
  if (name && (name === seedName || name.endsWith("." + seedName))) {
    try {
      const found = await readAgentIdentity(name);
      if (found.account === picked) identity = found;
    } catch {}
  }
  return (
    <>
      {!info.cursor && (
        <p role="status">Waiting for the first confirmed Hedera event page.</p>
      )}
      {info.cursor && (
        <p className="meta">
          {info.complete
            ? "Hedera logs checked through"
            : "Indexing Hedera logs through"}{" "}
          {info.cursor}.
        </p>
      )}
      <ul className="register">
        <li>
          <div className="identity">
            <span>Seed</span>
            <a href={link(seed)}>{seedName}</a>
          </div>
          <div>
            <a href={"/#account-" + seed.toLowerCase()}>View credit account</a>
          </div>
        </li>
        {info.edges.map((e) => (
          <li key={e.account}>
            <div className="identity" style={{ "--depth": 1 } as CSSProperties}>
              <span>
                Sponsored by{" "}
                <a href={link(e.parent)}>{rowName(info.edges, e.parent)}</a>
              </span>
              <a href={link(e.account)}>{e.name ?? e.account}</a>
            </div>
            <div>
              <strong>{e.status}</strong> · {e.detail}
              <br />
              {e.hederaBlock && <small>Hedera {e.hederaBlock}</small>}{" "}
              {e.ensBlock && <small>· Sepolia {e.ensBlock}</small>}{" "}
              {e.lastTx && (
                <a href={"https://sepolia.etherscan.io/tx/" + e.lastTx}>
                  Name transaction
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
      {info.next && (
        <p>
          <a href={"/names?after=" + encodeURIComponent(info.next)}>
            More sponsored names
          </a>
        </p>
      )}
      {picked && (
        <section id="identity" tabIndex={-1}>
          <h2>Live identity</h2>
          {selectedRow?.name && selectedRow.name.endsWith("." + seedName) && selectedRow.status !== "inactive" && (
            <p><a href={"/names/consent?account=" + picked}>Sign consent for this account</a></p>
          )}
          {identity ? (
            <>
              <p>
                {identity.name} resolves to{" "}
                <a href={"https://hashscan.io/testnet/account/" + picked}>
                  {picked}
                </a>
                . Its signed consent expires{" "}
                {new Date(Number(identity.expiresAt) * 1000).toISOString()}.
              </p>
              <p>
                Sepolia block {String(identity.ensBlock)} · Hedera block{" "}
                {String(identity.hederaBlock)} · Test USDC
              </p>
            </>
          ) : (
            <p>
              {!selectedRow && picked !== seed
                ? "No confirmed delegation has been indexed for this account."
                : "The selected identity could not be verified from its current resolver records."}
            </p>
          )}
        </section>
      )}
    </>
  );
}
export default async function Names({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; after?: string }>;
}) {
  const { account, after } = await searchParams;
  return (
    <div className="page">
      <header>
        <a className="wordmark" href="/">
          Heirloan
        </a>
        <nav aria-label="Main">
          <a href="/">Credit tree</a>
          <a href="/books">Books</a>
          <a href="/apply">Apply</a>
        </nav>
        <span>Hedera testnet</span>
      </header>
      <main id="main" tabIndex={-1}>
        <section className="intro">
          <h1>ENS names</h1>
          <p>
            Follow each Hedera sponsorship to its nested Sepolia name. Select a
            name to verify its current operating account.
          </p>
          <a href="/names/consent">Sign nested-name consent</a>
        </section>
        <Register selected={account} after={after} />
      </main>
      <footer>Unaudited · Testnet USDC only</footer>
    </div>
  );
}
