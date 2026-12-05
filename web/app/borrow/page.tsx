import { redirect } from "next/navigation";
import { positiveId } from "../../lib/borrower";
import chrome from "../apply/apply.module.css";
import manage from "../manage/manage.module.css";
import BorrowerEntry from "./BorrowerEntry";

export default async function FindBorrowerRecord({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string | string[]; id?: string | string[] }>;
}) {
  const { kind, id } = await searchParams;
  if ((kind === "offer" || kind === "loan") && typeof id === "string" && positiveId(id))
    redirect("/borrow/" + kind + "/" + id);
  return (
    <div className={chrome.surface}>
      <header className={chrome.header}>
        <a className={chrome.brand} href="/">Heirloan</a>
        <nav aria-label="Main">
          <a href="/">Credit tree</a>
          <a href="/books">Books</a>
          <a href="/apply">Apply</a>
          <a href="/manage">Manage</a>
        </nav>
        <span className={chrome.network}>Hedera testnet</span>
      </header>
      <main className={chrome.main} id="main" tabIndex={-1}>
        <div className={chrome.heading}>
          <h1>Find an offer or loan</h1>
        </div>
        <BorrowerEntry>
          <form action="/borrow">
            <div className={manage.fields}>
              <label htmlFor="record-kind">Record
                <select id="record-kind" name="kind" defaultValue={kind === "loan" ? "loan" : "offer"}>
                  <option value="offer">Offer</option>
                  <option value="loan">Loan</option>
                </select>
              </label>
              <label htmlFor="record-id">ID
                <input id="record-id" name="id" inputMode="numeric" pattern="[1-9][0-9]*" required maxLength={78} />
              </label>
            </div>
            <button className={manage.secondary}>View verified terms</button>
          </form>
          {(id !== undefined || kind !== undefined) && (
            <p className={manage.error} role="status">Enter a positive offer or loan ID.</p>
          )}
        </BorrowerEntry>
        <footer className={chrome.footer}>Unaudited · Testnet USDC only</footer>
      </main>
    </div>
  );
}
