import { redirect } from "next/navigation";
import { positiveId } from "../../lib/borrower";
export default async function FindBorrowerRecord({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; id?: string }>;
}) {
  const { kind, id } = await searchParams;
  if ((kind === "offer" || kind === "loan") && id && positiveId(id))
    redirect("/borrow/" + kind + "/" + id);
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
          <h1>Find an offer or loan</h1>
        </div>
        <form>
          <label htmlFor="record-kind">Record</label>{" "}
          <select
            id="record-kind"
            name="kind"
            defaultValue={kind === "loan" ? "loan" : "offer"}
          >
            <option value="offer">Offer</option>
            <option value="loan">Loan</option>
          </select>{" "}
          <label htmlFor="record-id">ID</label>{" "}
          <input
            id="record-id"
            name="id"
            inputMode="numeric"
            pattern="[1-9][0-9]*"
            required
            maxLength={78}
          />{" "}
          <button>View verified terms</button>
        </form>
        {(id !== undefined || kind !== undefined) && (
          <p role="status">Enter a positive offer or loan ID.</p>
        )}
      </main>
      <footer>Unaudited · Testnet USDC only</footer>
    </div>
  );
}
