import { notFound } from "next/navigation";
import { positiveId, readTerms } from "../../../../lib/borrower";
import Controls from "./Controls";
export const dynamic = "force-dynamic";
export default async function BorrowerPage({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}) {
  const { kind, id } = await params;
  if ((kind !== "offer" && kind !== "loan") || !positiveId(id)) notFound();
  const terms = await readTerms(kind, BigInt(id)).catch(() => undefined);
  if (terms === null) notFound();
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
          <h1>
            {kind === "offer" ? "Offer" : "Loan"} {id}
          </h1>
        </div>
        {terms ? (
          <Controls key={kind + id} initial={terms} />
        ) : (
          <p role="status">
            Hedera could not verify these terms.{" "}
            <a href={"/borrow/" + kind + "/" + id}>Retry</a>.
          </p>
        )}
      </main>
      <footer>
        Unaudited · Testnet USDC only <a href="/">Return to the credit tree</a>
      </footer>
    </div>
  );
}
