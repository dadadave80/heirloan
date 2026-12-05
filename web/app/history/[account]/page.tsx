import { notFound } from "next/navigation";
import { getAddress, isAddress } from "viem";
import { dayRange, loanHistory } from "../../../lib/loan-history";
export const dynamic = "force-dynamic";
export default async function History({
  params,
  searchParams,
}: {
  params: Promise<{ account: string }>;
  searchParams: Promise<{ day?: string }>;
}) {
  const { account } = await params;
  if (!isAddress(account)) notFound();
  const today = new Date().toISOString().slice(0, 10),
    day = (await searchParams).day ?? today;
  try {
    dayRange(day);
    if (day > today) notFound();
  } catch {
    notFound();
  }
  const rows = await loanHistory(getAddress(account), day).catch(() => null);
  return (
    <div className="page">
      <header>
        <a className="wordmark" href="/">
          Heirloan
        </a>
        <span>Hedera testnet</span>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="intro">
          <h1>Loan history</h1>
          <p className="identity">
            <a href={"/#account-" + account.toLowerCase()}>{account}</a>
          </p>
        </div>
        <form>
          <label htmlFor="history-day">Date (UTC)</label>{" "}
          <input
            id="history-day"
            name="day"
            type="date"
            defaultValue={day}
            max={today}
            required
          />{" "}
          <button>Show activity</button>
        </form>
        {rows === null ? (
          <p role="status">
            Mirror Node could not verify this history.{" "}
            <a href={"?day=" + day}>Retry</a>.
          </p>
        ) : rows.length === 0 ? (
          <p>No loan activity for this account on {day} UTC.</p>
        ) : (
          <ul className="register">
            {rows.map((r) => (
              <li key={r.time + "-" + r.index}>
                <div>
                  <strong>
                    {r.terms ? <a href={r.terms}>{r.title}</a> : r.title}
                  </strong>
                  {r.title.endsWith(" defaulted") && (
                    <>
                      {" "}
                      · <a href={"/loss/" + r.time}>Inspect the loss path</a>
                    </>
                  )}
                  <br />
                  <a href={"https://hashscan.io/testnet/transaction/" + r.time}>
                    Settlement receipt
                  </a>
                </div>
                <p>{r.detail}</p>
              </li>
            ))}
          </ul>
        )}
      </main>
      <footer>
        Unaudited · Testnet USDC only <a href="/">Return to the credit tree</a>
      </footer>
    </div>
  );
}
