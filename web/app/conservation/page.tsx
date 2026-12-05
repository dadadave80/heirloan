import { unstable_cache } from "next/cache";
import manifest from "../../generated/conservation.json";
import { AllocationReplay } from "./AllocationReplay";
import { conservation } from "../../lib/conservation";
import { usdc } from "../../lib/tree";
export const dynamic = "force-dynamic";
const explorer = "https://hashscan.io/testnet";
const verifiedReplay = unstable_cache(async () => {
  const run = await conservation();
  if (!run) return null;
  return {
    before: run.before, after: run.after,
    total: usdc(run.total), aggregate: usdc(run.aggregate),
    start: usdc(run.start), end: usdc(run.end), startUnits: String(run.start),
    steps: run.steps.map(({ child, hash, allocation }) => ({
      child, hash, amount: usdc(allocation), units: String(allocation),
    })),
  };
}, ["conservation-replay", JSON.stringify(manifest)]);
export default async function Conservation() {
  const evidence = await verifiedReplay().catch(() => undefined);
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
              The sponsor divided {evidence.total} test USDC of existing
              borrowing capacity among twenty new accounts.
            </p>
            <dl className="summary">
              <div>
                <dt>Total credit before</dt>
                <dd>{evidence.aggregate}</dd>
              </div>
              <div>
                <dt>Total credit after</dt>
                <dd>{evidence.aggregate}</dd>
              </div>
            </dl>
            <p>
              The sponsor’s limit went from {evidence.start} to{" "}
              {evidence.end} test USDC. Its twenty children gained the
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
              start={evidence.startUnits}
              allocations={evidence.steps.map((s) => s.units)}
            />
            <details>
              <summary>Inspect the 20 delegation receipts</summary>
              <ol className="register">
                {evidence.steps.map((s) => (
                  <li key={s.hash}>
                    <div className="identity">
                      <a href={"/history/" + s.child}>{s.child}</a>
                      <small>
                        Credit received · {s.amount} test USDC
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
