import { AllocationReplay } from "./AllocationReplay";
import { conservation } from "../../lib/conservation";
import { usdc } from "../../lib/tree";
export const dynamic = "force-dynamic";
const explorer = "https://hashscan.io/testnet";
export default async function Conservation() {
  const evidence = await conservation().catch(() => undefined);
  return (
    <div className="page">
      <header>
        <a className="wordmark" href="/">
          Heirloan
        </a>
        <span>Hedera testnet</span>
      </header>
      <main id="main" tabIndex={-1}>
        <h1>Twenty identities, one credit limit</h1>
        {evidence === null ? (
          <p>
            The twenty-account demonstration has no published receipt set yet.
          </p>
        ) : !evidence ? (
          <p>
            Hedera could not confirm the complete delegation run.{" "}
            <a href="/conservation">Retry</a> or{" "}
            <a href={explorer}>check HashScan</a>.
          </p>
        ) : (
          <>
            <p>
              The sponsor divided {usdc(evidence.total)} test USDC of existing
              borrowing capacity among twenty new accounts.
            </p>
            <dl className="summary">
              <div>
                <dt>Total credit before</dt>
                <dd>{usdc(evidence.aggregate)}</dd>
              </div>
              <div>
                <dt>Total credit after</dt>
                <dd>{usdc(evidence.aggregate)}</dd>
              </div>
            </dl>
            <p>
              The sponsor’s limit went from {usdc(evidence.start)} to{" "}
              {usdc(evidence.end)} test USDC. Its twenty children gained the
              difference.
            </p>
            <p>
              <a href={explorer + "/block/" + evidence.before}>
                Before block {evidence.before}
              </a>{" "}
              ·{" "}
              <a href={explorer + "/block/" + evidence.after}>
                After block {evidence.after}
              </a>
            </p>
            <AllocationReplay
              start={String(evidence.start)}
              allocations={evidence.steps.map((s) => String(s.allocation))}
            />
            <details>
              <summary>Inspect the 20 delegation receipts</summary>
              <ol className="register">
                {evidence.steps.map((s) => (
                  <li key={s.hash}>
                    <div className="identity">
                      <a href={"/history/" + s.child}>{s.child}</a>
                      <small>
                        Credit received · {usdc(s.allocation)} test USDC
                      </small>
                    </div>
                    <a href={explorer + "/transaction/" + s.hash}>
                      Delegation receipt
                    </a>
                  </li>
                ))}
              </ol>
            </details>
          </>
        )}
      </main>
      <footer>
        <a href="/">Return to the credit tree</a>
      </footer>
    </div>
  );
}
