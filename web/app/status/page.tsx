import localFont from "next/font/local";
import { unstable_cache } from "next/cache";
import { freshness, sourceStatus } from "../../lib/source-status";
import "./status.css";

const sans = localFont({
  src: "./fonts/arimo-latin-wght-normal.woff2",
  variable: "--status-sans",
  weight: "400 700",
  display: "swap",
});
const serif = localFont({
  src: [
    { path: "./fonts/tinos-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/tinos-latin-700-normal.woff2", weight: "700" },
  ],
  variable: "--status-serif",
  display: "swap",
});
const wordmark = localFont({
  src: "./fonts/outfit-latin-wght-normal.woff2",
  variable: "--status-wordmark",
  weight: "500",
  preload: false,
  display: "swap",
});

export const dynamic = "force-dynamic";
export const metadata = { title: "Deployment status · Heirloan" };

const snapshot = unstable_cache(
  async () => {
    const rows = await sourceStatus();
    return { rows, checked: Math.floor(Date.now() / 1000) };
  },
  ["deployment-source-status-v1"],
  { revalidate: 30 },
);

const roles: Record<string, string> = {
  "Hedera Mirror Node": "Consensus state & account history",
  "Hedera EVM": "Smart contract JSON-RPC relay",
  "Sepolia ENS": "Cross-chain name resolution",
  "Underwriter service": "Verified application payment terms",
};

function utc(seconds: number) {
  return new Date(seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(".000Z", " UTC");
}
function tone(state: string) {
  return state === "Unavailable" ? "down" : state.toLowerCase();
}
function Links() {
  return (
    <>
      <a href="/">Credit tree</a>
      <a href="/books">Books</a>
      <a href="/apply">Apply</a>
    </>
  );
}
export default async function Status() {
  const { rows: observations, checked } = await snapshot();
  const now = Math.floor(Date.now() / 1000);
  const rows = observations.map((row) => ({
    ...row,
    status: row.evidence ? freshness(row.evidence.timestamp, now) : row.status,
  }));
  const states = ["Fresh", "Stale", "Unavailable"] as const;
  const counts = states.map(
    (state) => rows.filter((r) => r.status === state).length,
  );
  const core = rows.slice(0, 2);
  const coreState = states.findLast((state) =>
    core.some((r) => r.status === state),
  )!;
  const mirror = rows[0]?.evidence;
  return (
    <div
      className={`source-register ${sans.variable} ${serif.variable} ${wordmark.variable}`}
    >
      <div className="page">
        <header className="site-header">
          <a className="brand" href="/">
            <span className="brand-dot" aria-hidden="true" />
            Heirloan
          </a>
          <nav className="site-nav" aria-label="Primary">
            <Links />
          </nav>
        </header>
        <div
          className="status-strip"
          role="region"
          aria-label="Network summary"
        >
          <div className="strip-cell">
            Status:{" "}
            <strong>
              {counts[0] === rows.length ? "Operational" : "Check sources"}
            </strong>
          </div>
          <div className="strip-cell">
            Chain: <strong>Hedera Testnet</strong>
          </div>
          <div className="strip-cell">
            Block: <strong>{mirror?.block ?? "Unavailable"}</strong>
          </div>
          <div className="strip-cell">
            Checked: <strong>{utc(checked)}</strong>
          </div>
        </div>
        <main id="main" tabIndex={-1}>
          <section className="title-band" aria-labelledby="page-heading">
            <div className="kicker-row">
              <p className="kicker">Heirloan · Testnet operations</p>
              <span className="title-disc" aria-hidden="true" />
            </div>
            <h1 className="page-title" id="page-heading">
              Deployment status
            </h1>
            <div className="verdict-row">
              <span className="verdict-indicator">
                <span
                  className={"dot dot--" + tone(coreState)}
                  aria-hidden="true"
                />
                {core.every((r) => r.status === "Fresh")
                  ? "Core Hedera feeds fresh"
                  : "Check core Hedera feeds"}
              </span>
              <span className="verdict-note">
                Read-only register ·{" "}
                {counts
                  .map((n, i) => n + " " + states[i].toLowerCase())
                  .join(", ")}
              </span>
            </div>
          </section>
          <section
            className="ledger-section"
            aria-label="Deployment data sources"
          >
            <table className="ledger-table">
              <caption className="sr-only">
                Verified deployment data sources on Hedera testnet
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="col-source">
                    Source
                  </th>
                  <th scope="col" className="col-verified">
                    Last verified
                  </th>
                  <th scope="col" className="col-link">
                    Endpoint
                  </th>
                  <th scope="col" className="col-status">
                    State
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ name, href, evidence, status }) => (
                  <tr key={name}>
                    <td className="col-source" data-label="Source">
                      <p className="source-name">{name}</p>
                      <span className="source-role">{roles[name]}</span>
                    </td>
                    <td
                      className="col-verified tabular"
                      data-label="Last verified"
                    >
                      <span className="verified-time">
                        {evidence
                          ? utc(evidence.timestamp)
                          : "No verified response"}
                      </span>
                      <span className="verified-block">
                        {evidence?.block
                          ? "Block " + evidence.block
                          : evidence
                            ? "Application terms verified"
                            : "Inspect the source and retry"}
                      </span>
                    </td>
                    <td className="col-link" data-label="Endpoint">
                      <a className="source-link" href={href}>
                        {href.startsWith("https:")
                          ? new URL(href).hostname
                          : href === "/names"
                            ? "Inspect ENS records"
                            : "Inspect service terms"}
                      </a>
                    </td>
                    <td className="col-status" data-label="State">
                      <span
                        className={"status-tag status-tag--" + tone(status)}
                      >
                        <span
                          className={"dot dot--" + tone(status)}
                          aria-hidden="true"
                        />
                        {status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="rules-band" aria-label="State definitions">
            {[
              [
                "fresh",
                "Fresh",
                "Within five minutes",
                "The block or verified service response is at most five minutes old.",
              ],
              [
                "stale",
                "Stale",
                "Older source data",
                "The block or verified service response is more than five minutes old.",
              ],
              [
                "down",
                "Unavailable",
                "No verified response",
                "The source could not be verified. Inspect its link, then reload to check again.",
              ],
            ].map(([key, label, title, copy]) => (
              <div className="rule-col" key={key}>
                <div className="rule-label">
                  <span className={"dot dot--" + key} aria-hidden="true" />
                  {label}
                </div>
                <h2 className="rule-heading">{title}</h2>
                <p className="rule-copy">{copy}</p>
              </div>
            ))}
          </section>
        </main>
        <footer className="site-footer">
          <div className="footer-brand">
            <span className="hedera-wordmark">Hedera</span>
            <span className="footer-meta">
              Hedera Testnet · Read-only financial register
            </span>
          </div>
          <nav className="footer-links" aria-label="Footer">
            <Links />
          </nav>
        </footer>
      </div>
    </div>
  );
}
