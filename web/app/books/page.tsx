import { DecisionCounterfactual } from "./DecisionCounterfactual";
import type { Metadata } from "next";
import {
  readPublicBooks,
  readJournalCosts,
  topicCreation,
  messageLink,
  topicLink,
  units,
  utc,
  type Entry,
} from "../../lib/books";
import type { Book, BookKind } from "../../../agent/src/books";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Books · Heirloan",
  description:
    "Public testnet income, expenses, loan outcomes and settlement receipts.",
};
const kind: Record<BookKind, string> = {
  application: "Application fee",
  risk: "Risk check",
  capital: "Seed deposit",
  capitalGrant: "Isolated seed capital grant from hbar1",
  prefund: "Interest subsidy",
  applicationSubsidy: "Application fee subsidy",
  draw: "Principal drawn",
  principal: "Principal returned",
  sponsor: "Sponsor premium",
  retained: "Treasury premium",
  earned: "Borrower earned credit",
  loss: "Principal loss",
  gasFunding: "Gas funding",
  reserve: "Schedule reserve transfer",
  network: "Network fee",
};
const affiliations: Record<string, string> = {
  "in-house": "In-house",
  independent: "Independent",
  unverified: "Unverified",
};
const affiliation = (v: unknown) =>
  typeof v === "string" && Object.hasOwn(affiliations, v)
    ? affiliations[v]
    : "Unverified";
function Proof({ entry }: { entry: Entry }) {
  return (
    <span className="proof">
      {entry.sequences.map((n) => (
        <a key={n} href={messageLink(n)} aria-label={"HCS message " + n}>
          #{n}
        </a>
      ))}
    </span>
  );
}
function Metric({
  label,
  value,
  asset,
}: {
  label: string;
  value: number;
  asset: "HBAR" | "USDC";
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={value < 0 ? "negative" : undefined}>
        {units(value, asset)} <small>{asset}</small>
      </dd>
    </div>
  );
}
function Journal({
  data: d,
  fees,
}: {
  data: Awaited<ReturnType<typeof readPublicBooks>>;
  fees: Awaited<ReturnType<typeof readJournalCosts>> | null;
}) {
  const hasTotals = d.entries.length > 0 && d.incomplete === 0 && d.reconciled;
  const lastState = new Map<string, Entry>();
  for (const e of d.outcomes)
    if (e.record.loanId)
      lastState.set(
        String(e.record.body.diamond ?? "") + ":" + e.record.loanId,
        e,
      );
  const states = [...lastState.values()];
  const repaid = states.filter((e) => e.record.body.state === "repaid").length,
    defaulted = states.filter(
      (e) => e.record.body.state === "defaulted",
    ).length;
  const pending = states.filter((e) =>
    ["active", "pending"].includes(String(e.record.body.state)),
  ).length;
  const scores = states.flatMap((e) => {
    if (
      !e.record.applicationId ||
      !["repaid", "defaulted"].includes(String(e.record.body.state))
    )
      return [];
    const decision = d.decisions.find(
      (x) => x.record.applicationId === e.record.applicationId,
    );
    const p = decision?.record.body.beliefAtDecision;
    return typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 1
      ? [{ p, y: Number(e.record.body.state === "defaulted") }]
      : [];
  });
  const times = d.entries
    .filter((e) => (e.record as Book).body.fixture === undefined)
    .map((e) => String(e.record.body.timestamp))
    .sort((a, b) => a.padStart(21, "0").localeCompare(b.padStart(21, "0")));
  return (
    <>
      <div className="meta">
        <span>
          Mirror checked{" "}
          {utc(String(Math.floor(Date.parse(d.asOf) / 1000)) + ".000000000")}
        </span>
        <a href={topicLink}>
          HCS topic 0.0.11737491 ·{" "}
          {d.cutoff ? "through #" + d.cutoff : "no messages"}
        </a>
      </div>
      {d.incomplete > 0 && (
        <p role="status" className="book-notice">
          Awaiting remaining HCS messages for {d.incomplete} journal{" "}
          {d.incomplete === 1 ? "entry" : "entries"}. Aggregate figures are
          pending.
        </p>
      )}
      {d.isolatedTotals && (
        <section aria-labelledby="isolated-books">
          <h2 id="isolated-books">Isolated breaker fixture</h2>
          <p>
            The project attributes the listed funding and fees to this fixture.
            The seed deposits capital and draws its own loan here. Default
            writes down the vault receivable while the drawn USDC stays with the
            seed.
          </p>
          <dl className="book-facts">
            <Metric
              label="Isolated fees on published successful steps"
              value={d.isolatedTotals.networkCostTinybars}
              asset="HBAR"
            />
            <Metric
              label="Isolated vault receivable written down"
              value={d.isolatedTotals.totals.loss}
              asset="USDC"
            />
          </dl>
          {d.isolatedOutcomes.map((e) => (
            <p key={e.record.id}>
              Isolated loan {e.record.loanId} · {String(e.record.body.state)} ·{" "}
              <Proof entry={e} />
            </p>
          ))}
        </section>
      )}
      <section aria-labelledby="income">
        <h2 id="income">Income and costs</h2>
        {hasTotals ? (
          <>
            <p>
              Public product settlements from {utc(times[0]!)} through{" "}
              {utc(times.at(-1)!)}.
            </p>
            <dl className="summary book-summary">
              <Metric
                label="Net income of seed account 0.0.11736783"
                value={d.totals.underwriterNetUSDC}
                asset="USDC"
              />
              <Metric
                label="Confirmed outside revenue"
                value={d.totals.confirmedOutsideRevenue}
                asset="USDC"
              />
              <Metric
                label="Network fees on published settlements"
                value={d.totals.networkCostTinybars}
                asset="HBAR"
              />
            </dl>
            <dl className="book-facts">
              <Metric
                label="Gross interest paid, all affiliations"
                value={d.totals.grossInterest}
                asset="USDC"
              />
              <Metric
                label="Net sponsor and treasury claims"
                value={d.totals.loanClaimIncome}
                asset="USDC"
              />
              <Metric
                label="Interest claims from independent borrowers"
                value={d.totals.independentInterest}
                asset="USDC"
              />
              <Metric
                label="Independent application fees"
                value={d.totals.outsideFees}
                asset="USDC"
              />
              <Metric
                label="Application fee subsidies"
                value={d.totals.totals.applicationSubsidy}
                asset="USDC"
              />
              <Metric
                label="Interest subsidy"
                value={d.totals.totals.prefund}
                asset="USDC"
              />
              <Metric
                label="Purchased risk checks"
                value={d.totals.totals.risk}
                asset="USDC"
              />
              <Metric
                label="In-house application fees"
                value={d.totals.inHouseFees}
                asset="USDC"
              />
              <Metric
                label="Unverified application fees"
                value={d.totals.unverifiedFees}
                asset="USDC"
              />
              <div>
                <dt>Independent paying accounts</dt>
                <dd>{d.totals.independentPayers.length}</dd>
              </div>
            </dl>
          </>
        ) : (
          <p>
            {d.entries.length
              ? "The figures will appear when the historical book entries reconcile and all message chunks are present."
              : "No financial entries have been published in this snapshot."}
          </p>
        )}
      </section>
      <section aria-labelledby="balances">
        <h2 id="balances">First-loan reconciliation</h2>
        <p>
          {d.reconciled
            ? "The published movements reconcile to the opening and closing Mirror balances of all four accounts."
            : d.historicCount +
              " of " +
              d.historicTotal +
              " historical book entries have been published. The balance check is pending."}
        </p>
        <p>
          Balance window from {utc(d.period.start)} through {utc(d.period.end)}.
          HCS setup and publication fees are reported in a{" "}
          <a href="https://github.com/dadadave80/heirloan/blob/main/docs/first-loan-books.md#hcs-publication-expenses">
            separate period
          </a>
          .
        </p>
        {d.reconciled && (
          <details>
            <summary>Inspect closing balances</summary>
            <ul className="book-list">
              {Object.entries(d.period.accounts).map(([role, id]) => {
                const b = d.period.closing[id as keyof typeof d.period.closing];
                return (
                  <li key={id}>
                    <strong>
                      {role === "payer"
                        ? "Schedule payer"
                        : role[0]!.toUpperCase() + role.slice(1)}
                    </strong>
                    <span>
                      {units(b.USDC, "USDC")} USDC · {units(b.HBAR, "HBAR")}{" "}
                      HBAR
                    </span>
                    <a
                      href={
                        "https://testnet.mirrornode.hedera.com/api/v1/accounts/" +
                        id +
                        "?transactions=false&timestamp=lte:" +
                        d.period.end
                      }
                    >
                      {id} · Mirror balance
                    </a>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
      </section>
      <section aria-labelledby="later-operations">
        <h2 id="later-operations">Operations after the first loan</h2>
        <p>
          After the closing balance snapshot at {utc(d.period.end)}, through the
          journal read above.
        </p>
        {hasTotals && (
          <dl className="book-facts">
            <Metric
              label="Subsequent seed-account net income"
              value={d.laterNetUSDC}
              asset="USDC"
            />
            <Metric
              label="Subsequent network fees in the settlement register"
              value={d.laterNetworkFees}
              asset="HBAR"
            />
          </dl>
        )}
        {fees ? (
          <>
            <dl className="book-facts">
              <Metric
                label="Topic creation fee"
                value={fees.creation}
                asset="HBAR"
              />
              <Metric
                label={
                  "HCS submission fees for " + fees.messageCount + " messages"
                }
                value={fees.submissions}
                asset="HBAR"
              />
            </dl>
            <p>
              Journal expenses come directly from the seed’s native{" "}
              <a
                href={
                  "https://hashscan.io/testnet/transaction/" + topicCreation
                }
              >
                creation receipt
              </a>{" "}
              and{" "}
              <a
                href={
                  "https://testnet.mirrornode.hedera.com/api/v1/transactions?account.id=" +
                  d.period.accounts.seed +
                  "&transactiontype=CONSENSUSSUBMITMESSAGE&timestamp=gte:" +
                  topicCreation +
                  "&order=asc"
                }
              >
                submission receipts
              </a>
              .
            </p>
          </>
        ) : (
          <p>
            Mirror could not confirm the period’s complete journal fee receipts.{" "}
            <a href="/books">Retry fee lookup</a>.
          </p>
        )}
      </section>
      <section aria-labelledby="outcomes">
        <h2 id="outcomes">Loan outcomes</h2>
        <p>
          {repaid} repaid · {defaulted} defaulted · {pending} reported pending.{" "}
          {scores.length
            ? scores.length +
              " matched decisions and mature outcomes" +
              ". Mean predicted default " +
              (
                (scores.reduce((s, r) => s + r.p, 0) / scores.length) *
                100
              ).toFixed(1) +
              "%, observed " +
              (
                (scores.reduce((s, r) => s + r.y, 0) / scores.length) *
                100
              ).toFixed(1) +
              "%."
            : "No mature outcome has a linked decision probability in this snapshot."}
        </p>
        {d.outcomes.length > 0 && (
          <ul className="book-list">
            {[...d.outcomes].reverse().map((e) => {
              const b = e.record.body;
              return (
                <li key={e.record.id}>
                  <strong>
                    Loan {e.record.loanId ?? "unassigned"} ·{" "}
                    {["active", "pending", "repaid", "defaulted"].includes(
                      String(b.state),
                    )
                      ? String(b.state)
                      : "unclassified"}
                  </strong>
                  <span>
                    {affiliation(b.affiliation)} · {utc(e.timestamp)}
                  </span>
                  <span>
                    <Proof entry={e} />
                    {typeof b.settlementReceipt === "string" &&
                      /^\d{1,11}\.\d{9}$/.test(b.settlementReceipt) && (
                        <>
                          {" "}
                          ·{" "}
                          <a
                            href={
                              "https://hashscan.io/testnet/transaction/" +
                              b.settlementReceipt
                            }
                          >
                            Settlement
                          </a>
                        </>
                      )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {d.decisions.length > 0 && (
        <section>
          <h2>Underwriting decisions</h2>
          <ul className="book-list">
            {[...d.decisions].reverse().map((e) => (
              <li key={e.record.id}>
                <strong>
                  {[
                    "lend",
                    "decline",
                    "buy-check",
                    "await-settlement",
                    "await-observation",
                  ].includes(String(e.record.body.action))
                    ? String(e.record.body.action)
                    : "Decision recorded"}
                </strong>
                <span>
                  {utc(e.timestamp)} ·{" "}
                  {typeof e.record.body.beliefAtDecision === "number"
                    ? "Estimated default " +
                      (e.record.body.beliefAtDecision * 100).toFixed(1) +
                      "%"
                    : "Probability unavailable"}
                </span>
                <Proof entry={e} />
                <div className="decision-controls">
                  <DecisionCounterfactual body={e.record.body} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="receipts">
        <h2 id="receipts">Settlement register</h2>
        {d.entries.length === 0 ? (
          <p>No settlement lines have appeared in the journal.</p>
        ) : (
          <div
            className="table-window"
            role="region"
            aria-label="Settlement register, scroll horizontally for all columns"
            tabIndex={0}
          >
            <table>
              <caption>
                Published testnet book entries, most recent settlement first
              </caption>
              <thead>
                <tr>
                  <th scope="col">Movement</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Affiliation</th>
                  <th scope="col">Settlement (UTC)</th>
                  <th scope="col">HCS</th>
                </tr>
              </thead>
              <tbody>
                {[...d.entries]
                  .sort((a, b) =>
                    String(b.record.body.timestamp)
                      .padStart(21, "0")
                      .localeCompare(
                        String(a.record.body.timestamp).padStart(21, "0"),
                      ),
                  )
                  .map((e) => {
                    const b = (e.record as Book).body;
                    return (
                      <tr key={e.record.id}>
                        <th scope="row">
                          {kind[b.kind]}
                          {b.fixture === "isolated-breaker" && (
                            <small> · Isolated breaker fixture</small>
                          )}
                        </th>
                        <td>
                          {units(b.amount, b.asset)} {b.asset}
                        </td>
                        <td>{affiliation(b.counterparty)}</td>
                        <td>
                          <a
                            href={
                              "https://hashscan.io/testnet/transaction/" +
                              b.timestamp
                            }
                          >
                            {utc(b.timestamp).replace(" UTC", "")}
                          </a>
                        </td>
                        <td>
                          <Proof entry={e} />
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
export default async function Books() {
  const data = await readPublicBooks().catch(() => null);
  const fees = data
    ? await readJournalCosts(data.submissionTimes).catch(() => null)
    : null;
  return (
    <div className="page">
      <header>
        <a className="wordmark" href="/">
          Heirloan
        </a>
        <nav aria-label="Main">
          <a href="/">Credit tree</a>
          <a href="/books" aria-current="page">
            Books
          </a>
          <a href="/apply">Apply</a>
          <a href="/manage">Manage</a>
        </nav>
        <span>Hedera testnet</span>
      </header>
      <main id="main" tabIndex={-1}>
        <section className="intro">
          <h1>Underwriter books</h1>
          <p>Income, expenses and loan outcomes recorded on Hedera testnet.</p>
        </section>
        {data ? (
          <Journal data={data} fees={fees} />
        ) : (
          <section>
            <h2>Journal unavailable</h2>
            <p>
              Mirror could not confirm a complete replay.{" "}
              <a href="/books">Retry</a> or{" "}
              <a href={topicLink}>inspect the HCS topic</a>.
            </p>
          </section>
        )}
      </main>
      <footer>
        Unaudited · Testnet assets only{" "}
        <a href="https://github.com/dadadave80/heirloan">
          Source and receipts ↗
        </a>
      </footer>
    </div>
  );
}
