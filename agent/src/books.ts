// Hedera testnet books. Amounts are integral native USDC base units or tinybars.
export type Counterparty = "in-house" | "independent" | "unverified";
export type Asset = "USDC" | "HBAR";
const kinds = {
  application: "USDC",
  risk: "USDC",
  capital: "USDC",
  prefund: "USDC",
  draw: "USDC",
  principal: "USDC",
  sponsor: "USDC",
  retained: "USDC",
  earned: "USDC",
  loss: "USDC",
  gasFunding: "HBAR",
  reserve: "HBAR",
  network: "HBAR",
} as const;
export type BookKind = keyof typeof kinds;
export type Evidence = {
  transactionId: string;
  timestamp: string;
  payer: string;
  seller: string;
  amount: number;
  counterparty: Counterparty;
};
export type PaymentEvidence = Evidence & { applicationId: string };
export type Book = {
  v: 1;
  type: "book";
  id: string;
  applicationId?: string;
  loanId?: string;
  body: Evidence & {
    schema: "heirloan-books-v1";
    asset: Asset;
    kind: BookKind;
  };
};
const account = /^0\.0\.[1-9]\d{0,17}$/;
const stamp = /^\d{1,11}\.\d{9}$/;
const tx = /^0\.0\.[1-9]\d{0,17}-\d{1,11}-\d{9}$/;
export function book(
  kind: BookKind,
  e: Evidence,
  link: { applicationId?: string; loanId?: string } = {},
): Book {
  if (
    !Object.hasOwn(kinds, kind) ||
    !tx.test(e.transactionId) ||
    !stamp.test(e.timestamp) ||
    !account.test(e.payer) ||
    (!account.test(e.seller) &&
      !(kind === "network" && e.seller === "network")) ||
    e.payer === e.seller ||
    !Number.isSafeInteger(e.amount) ||
    e.amount < 1 ||
    !["in-house", "independent", "unverified"].includes(e.counterparty) ||
    (link.applicationId !== undefined &&
      !/^0x[0-9a-f]{64}$/.test(link.applicationId)) ||
    (link.loanId !== undefined && !/^[1-9]\d*$/.test(link.loanId))
  )
    throw Error("Invalid testnet book entry");
  return {
    v: 1,
    type: "book",
    id:
      "book:296:" +
      e.timestamp +
      ":" +
      (kind === "risk" || kind === "application" ? "payment" : kind),
    ...link,
    body: {
      schema: "heirloan-books-v1",
      kind,
      asset: kinds[kind],
      transactionId: e.transactionId,
      timestamp: e.timestamp,
      payer: e.payer,
      seller: e.seller,
      amount: e.amount,
      counterparty: e.counterparty,
    },
  };
}
export function applicationPaymentBook({
  applicationId,
  ...e
}: PaymentEvidence) {
  return book("application", e, { applicationId });
}
export function riskPaymentBook({ applicationId, ...e }: PaymentEvidence) {
  return book("risk", e, { applicationId });
}
export type Balances = Record<string, { USDC: number; HBAR: number }>;
export function replayBooks(
  records: readonly Book[],
  opening: Balances = {},
  closing?: Balances,
) {
  const balances = structuredClone(opening);
  for (const [id, b] of Object.entries(balances))
    if (
      !account.test(id) ||
      ![b.USDC, b.HBAR].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw Error("Invalid opening balance");
  const totals = Object.fromEntries(
    Object.keys(kinds).map((k) => [k, 0]),
  ) as Record<BookKind, number>;
  const outsidePayers = new Set<string>(),
    seen = new Map<string, string>();
  const paymentReceipts = new Map<string, string>();
  let outsideFees = 0,
    inHouseFees = 0,
    unverifiedFees = 0;
  const checkInteger = (n: number) => {
    if (!Number.isSafeInteger(n)) throw Error("Ledger precision exceeded");
    return n;
  };
  for (const r of records) {
    const { body: b, applicationId, loanId } = r;
    const normalized = book(b.kind, b, {
      ...(applicationId === undefined ? {} : { applicationId }),
      ...(loanId === undefined ? {} : { loanId }),
    });
    if (
      r.type !== "book" ||
      r.v !== 1 ||
      r.id !== normalized.id ||
      b.schema !== normalized.body.schema ||
      b.asset !== normalized.body.asset
    )
      throw Error("Invalid journal book envelope");
    const key = JSON.stringify(normalized);
    if (seen.has(r.id)) {
      if (seen.get(r.id) !== key) throw Error("Conflicting replay");
      continue;
    }
    if (b.kind === "application" || b.kind === "risk") {
      if (paymentReceipts.has(b.transactionId))
        throw Error("Settlement transaction used twice");
      paymentReceipts.set(b.transactionId, r.id);
    }
    seen.set(r.id, key);
    totals[b.kind] = checkInteger(totals[b.kind] + b.amount);
    // A default writes down the loan receivable. Cash moved at draw time.
    if (b.kind !== "loss") {
      if (balances[b.payer])
        balances[b.payer]![b.asset] = checkInteger(
          balances[b.payer]![b.asset] - b.amount,
        );
      if (balances[b.seller])
        balances[b.seller]![b.asset] = checkInteger(
          balances[b.seller]![b.asset] + b.amount,
        );
    }
    if (b.kind === "application") {
      if (b.counterparty === "independent") {
        outsideFees = checkInteger(outsideFees + b.amount);
        outsidePayers.add(b.payer);
      } else if (b.counterparty === "in-house")
        inHouseFees = checkInteger(inHouseFees + b.amount);
      else unverifiedFees = checkInteger(unverifiedFees + b.amount);
    }
  }
  if (closing) {
    if (
      Object.keys(closing).length !== Object.keys(balances).length ||
      Object.entries(closing).some(
        ([a, b]) =>
          !balances[a] ||
          b.USDC !== balances[a]!.USDC ||
          b.HBAR !== balances[a]!.HBAR,
      )
    )
      throw Error("Mirror closing balance differs from journal");
  }
  return {
    balances,
    totals,
    uniqueRecords: seen.size,
    outsideFees,
    inHouseFees,
    unverifiedFees,
    independentPayers: [...outsidePayers].sort(),
    grossInterest: checkInteger(
      totals.sponsor + totals.retained + totals.earned,
    ),
    loanClaimIncome: checkInteger(
      totals.sponsor + totals.retained - totals.loss,
    ),
    underwriterNetUSDC: checkInteger(
      totals.sponsor +
        totals.retained +
        totals.application -
        totals.prefund -
        totals.risk -
        totals.loss,
    ),
    networkCostTinybars: totals.network,
  };
}
