import evidence from "../agent/data/first-loan-books.json";
import { book, replayBooks, type BookKind } from "../agent/src/books";

export const firstLoanBooks = evidence.lines.map((line) => {
  if (line.counterparty !== "in-house")
    throw Error("Unexpected first-loan counterparty");
  return book(
    line.kind as BookKind,
    { ...line, counterparty: "in-house" },
    { loanId: "1" },
  );
});
export const firstLoanPeriod = {
  start: evidence.start,
  end: evidence.end,
  opening: evidence.opening,
  closing: evidence.closing,
};
if (import.meta.main)
  console.log(
    JSON.stringify(
      {
        period: firstLoanPeriod,
        books: firstLoanBooks,
        reconciliation: replayBooks(
          firstLoanBooks,
          evidence.opening,
          evidence.closing,
        ),
      },
      null,
      2,
    ),
  );

type MirrorRow = {
  transaction_id: string;
  consensus_timestamp: string;
  charged_tx_fee: number;
  result: string;
  transfers: { account: string; amount: number }[];
  token_transfers: { account: string; amount: number; token_id: string }[];
};
const base = "https://testnet.mirrornode.hedera.com/api/v1";
export async function verifyFirstLoanMirror(request = fetch) {
  const rows = new Map<string, MirrorRow>();
  const accounts = Object.values(evidence.accounts);
  for (const account of accounts) {
    for (const [position, expected] of [
      ["start", evidence.opening],
      ["end", evidence.closing],
    ] as const) {
      const ts = evidence[position];
      const r = await request(
        base +
          "/accounts/" +
          account +
          "?transactions=false&timestamp=lte:" +
          ts,
        { redirect: "error", signal: AbortSignal.timeout(20000) },
      );
      if (
        r.status === 404 &&
        account === evidence.accounts.payer &&
        position === "start"
      )
        continue;
      if (!r.ok) throw Error("Mirror balance unavailable for " + account);
      const b = (
        (await r.json()) as {
          balance: {
            timestamp: string;
            balance: number;
            tokens: { token_id: string; balance: number }[];
          };
        }
      ).balance;
      const want = (expected as Record<string, { USDC: number; HBAR: number }>)[
        account
      ]!;
      if (
        b.timestamp !== ts ||
        b.balance !== want.HBAR ||
        (b.tokens.find((t) => t.token_id === "0.0.429274")?.balance ?? 0) !==
          want.USDC
      )
        throw Error("Mirror balance mismatch at " + ts + " for " + account);
    }
    const res = await request(
      base +
        "/transactions?account.id=" +
        account +
        "&timestamp=gt:" +
        evidence.start +
        "&timestamp=lte:" +
        evidence.end +
        "&limit=100&order=asc",
      { redirect: "error", signal: AbortSignal.timeout(20000) },
    );
    if (!res.ok) throw Error("Mirror rows unavailable");
    const data = (await res.json()) as {
      transactions: MirrorRow[];
      links: { next: string | null };
    };
    if (data.links.next !== null)
      throw Error(
        "Unexpected additional transactions in fixed evidence window",
      );
    for (const r of data.transactions) rows.set(r.consensus_timestamp, r);
  }
  const periods = new Set(firstLoanBooks.map((line) => line.body.timestamp));
  if (rows.size !== periods.size)
    throw Error("Unbooked Mirror transaction count");
  for (const ts of periods) {
    const group = firstLoanBooks.filter((x) => x.body.timestamp === ts);
    const row = rows.get(ts);
    if (
      !row ||
      row.result !== "SUCCESS" ||
      group.some((x) => x.body.transactionId !== row.transaction_id)
    )
      throw Error("Missing settled transaction at " + ts);
    const zero = Object.fromEntries(
      accounts.map((id) => [id, { USDC: 0, HBAR: 0 }]),
    );
    const replay = replayBooks(group, zero);
    if (replay.networkCostTinybars !== row.charged_tx_fee)
      throw Error("Native fee mismatch at " + ts);
    for (const account of accounts) {
      const hbar = row.transfers
        .filter((t) => t.account === account)
        .reduce((sum, t) => sum + t.amount, 0);
      const usdc = row.token_transfers
        .filter((t) => t.token_id === "0.0.429274" && t.account === account)
        .reduce((sum, t) => sum + t.amount, 0);
      if (
        hbar !== replay.balances[account]!.HBAR ||
        usdc !== replay.balances[account]!.USDC
      )
        throw Error("Cash movement mismatch at " + ts);
    }
  }
  return {
    accountCount: accounts.length,
    transactionCount: rows.size,
    bookLines: firstLoanBooks.length,
  };
}
if (import.meta.main && process.argv.includes("--verify-mirror"))
  console.log(await verifyFirstLoanMirror());
