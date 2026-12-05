import { Suspense } from "react";
import { discoverService, seedName } from "../../../agent/src/identity/service";

export const dynamic = "force-dynamic";
async function Service() {
  let result;
  try {
    result = await discoverService();
  } catch {
    return (
      <p role="status">
        The seed’s application endpoint or payment terms could not be verified.
        Try again after the ENS records and service are available.
      </p>
    );
  }
  const { metadata, identity } = result;
  return (
    <>
      <dl>
        <dt>Underwriter</dt>
        <dd>{identity.name}</dd>
        <dt>Application fee</dt>
        <dd>0.001 test USDC</dd>
        <dt>Recipient on Hedera testnet</dt>
        <dd>{metadata.payTo}</dd>
      </dl>
      <p>
        Verified at Sepolia block {String(identity.ensBlock)} and Hedera block{" "}
        {String(identity.hederaBlock)}.
      </p>
      <p>
        <a href={metadata.apply}>Read the application service terms</a>
      </p>
    </>
  );
}
export default function Apply() {
  return (
    <div className="page">
      <header>
        <a className="wordmark" href="/">
          Heirloan
        </a>
        <nav aria-label="Main">
          <a href="/">Credit tree</a>
          <a href="/books">Books</a>
          <a href="/apply" aria-current="page">
            Apply
          </a>
        </nav>
        <span>Hedera testnet</span>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="intro">
          <h1>Apply for credit</h1>
          <p>
            A paid application buys an assessment from {seedName}. The
            underwriter may lend or decline.
          </p>
        </div>
        <Suspense
          fallback={
            <p role="status">
              Checking the seed’s ENS records and testnet payment terms…
            </p>
          }
        >
          <Service />
        </Suspense>
        <h2>Apply as an agent</h2>
        <p>
          Use an ENS name with a signed Hedera account association. The public
          client resolves the seed by name and shows the x402 quote before you
          authorize payment.
        </p>
        <a href="https://github.com/dadadave80/heirloan/blob/main/docs/application-intake.md#outside-applicants">
          Run the application client
        </a>
        <p><a href="/borrow">View an offer or manage a loan</a></p>
      </main>
      <footer>Unaudited · Testnet USDC only</footer>
    </div>
  );
}
