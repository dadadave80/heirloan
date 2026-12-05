import { notFound } from "next/navigation";
import { settledLoss } from "../../../lib/loss";
import { readTree, usdc } from "../../../lib/tree";
import { Replay } from "./Replay";
export default async function Loss({
  params,
}: {
  params: Promise<{ timestamp: string }>;
}) {
  const { timestamp } = await params;
  if (!/^\d{10}\.\d{9}$/.test(timestamp)) notFound();
  const receipt = "https://hashscan.io/testnet/transaction/" + timestamp;
  async function verified() {
    const loss = await settledLoss(timestamp);
    const tree = await readTree(loss.block);
    const accounts = new Map(
      tree.rows.map((r) => [r.address.toLowerCase(), r]),
    );
    loss.path.forEach((p, i) => {
      const row = accounts.get(p.node.toLowerCase());
      if (
        !row ||
        (loss.path[i + 1] &&
          row.parent.toLowerCase() !== loss.path[i + 1]!.node.toLowerCase()) ||
        (p.baseBurn > 0n && row.depth !== 0)
      )
        throw Error("Sponsor path mismatch");
    });
    const rows = tree.rows.map((row) => {
      const i = loss.path.findIndex(
          (l) => l.node.toLowerCase() === row.address.toLowerCase(),
        ),
        step = loss.path[i];
      return {
        address: row.address,
        depth: row.depth,
        limit: usdc(row.limit),
        ...(step
          ? {
              effect: {
                step: i,
                edge: usdc(step.edgeReduction),
                earned: usdc(step.earnedBurn),
                base: usdc(step.baseBurn),
              },
            }
          : {}),
      };
    });
    return { loss, rows };
  }
  const view = await verified().catch(() => null);
  return (
    <div className="page">
      <header>
        <a className="wordmark" href="/">
          Heirloan
        </a>
        <span>Hedera testnet</span>
      </header>
      <main id="main" tabIndex={-1}>
        <h1>Loan loss</h1>
        {view ? (
          <>
            <p>
              Loan {String(view.loss.loanId)} defaulted on{" "}
              {usdc(view.loss.principal)} test USDC.{" "}
              {view.loss.scheduled
                ? "The scheduled callback"
                : "The settlement transaction"}{" "}
              applied the loss to {view.loss.path.length} accounts. All amounts
              below are in test USDC.
            </p>
            <p>
              <a href={receipt}>Native settlement receipt</a> · Block{" "}
              {view.loss.block}
            </p>
            <Replay rows={view.rows} />
          </>
        ) : (
          <p>
            Hedera could not verify a loan default at this timestamp.{" "}
            <a href={receipt}>Inspect the native receipt</a> or{" "}
            <a href={"/loss/" + timestamp}>retry</a>.
          </p>
        )}
      </main>
      <footer>
        <a href="/">Return to the credit tree</a>
      </footer>
    </div>
  );
}
