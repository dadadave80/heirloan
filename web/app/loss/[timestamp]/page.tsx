import { unstable_cache } from "next/cache";
import { notFound } from "next/navigation";
import { settledLoss } from "../../../lib/loss";
import { readTree, usdc } from "../../../lib/tree";
import { Replay } from "./Replay";
const verified = unstable_cache(async (timestamp: string) => {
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
  return {
    loanId: String(loss.loanId),
    principal: usdc(loss.principal),
    scheduled: loss.scheduled,
    pathLength: loss.path.length,
    block: loss.block,
    rows,
  };
}, ["verified-testnet-loss-v1"]);

export const dynamic = "force-dynamic";

export default async function Loss({
  params,
}: {
  params: Promise<{ timestamp: string }>;
}) {
  const { timestamp } = await params;
  if (!/^\d{10}\.\d{9}$/.test(timestamp)) notFound();
  const receipt = "https://hashscan.io/testnet/transaction/" + timestamp;
  const view = await verified(timestamp).catch(() => null);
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
              Loan {view.loanId} defaulted on{" "}
              {view.principal} test USDC.{" "}
              {view.scheduled
                ? "The scheduled callback"
                : "The settlement transaction"}{" "}
              applied the loss to {view.pathLength} accounts. All amounts
              below are in test USDC.
            </p>
            <p>
              <a href={receipt}>Native settlement receipt</a> · Block{" "}
              {view.block}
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
