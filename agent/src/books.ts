import historic from "../data/first-loan-books.json";
// Hedera testnet books. Amounts are integral native USDC base units or tinybars.
export type Counterparty = "in-house" | "independent" | "unverified";
export type Asset = "USDC" | "HBAR";
const kinds = {
  application: "USDC",
  risk: "USDC",
  capital: "USDC",
  capitalGrant: "USDC",
  prefund: "USDC",
  applicationSubsidy: "USDC",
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
export const isolatedDiamond = "0x34ef74aa32727e6f1579458fe59646f1ed9af698";
export type Evidence = {
  fixture?: "isolated-breaker";
  scheduled?: true;
  receiptLineCount?: number;
  beneficiary?: string;
  nonce?: number;
  leg?: number;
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
// One in-house contribution made before the isolated vault deposit. The native
// parent pays gas and its HTS child delivers the tokens.
export const isolatedCapitalGrant = {
  hash: "0xc5fc68266d97cca0797c8df92804f5c6cdecf0a93ed772e845e8cb30a3dac22f",
  transactionId: "0.0.7314364-1796461461-154439497",
  payer: "0.0.10499114",
  lines: [
    {
      kind: "network",
      timestamp: "1796461467.799432928",
      nonce: 0,
      seller: "network",
      amount: 6968052,
    },
    {
      kind: "capitalGrant",
      timestamp: "1796461467.799432929",
      nonce: 1,
      seller: "0.0.11736783",
      amount: 41000,
    },
  ],
} as const;
export function isolatedCapitalGrantBooks() {
  return isolatedCapitalGrant.lines.map(({ kind, ...line }) =>
    book(kind, {
      ...line,
      transactionId: isolatedCapitalGrant.transactionId,
      payer: isolatedCapitalGrant.payer,
      fixture: "isolated-breaker",
      counterparty: "in-house",
    }),
  );
}
export function book(
  kind: BookKind,
  e: Evidence,
  link: { applicationId?: string; loanId?: string } = {},
): Book {
  const grantLine = isolatedCapitalGrant.lines.find(
    (line) => line.timestamp === e.timestamp,
  );
  if (
    grantLine ||
    kind === "capitalGrant" ||
    e.transactionId === isolatedCapitalGrant.transactionId
  ) {
    if (
      !grantLine ||
      kind !== grantLine.kind ||
      e.payer !== isolatedCapitalGrant.payer ||
      e.transactionId !== isolatedCapitalGrant.transactionId ||
      e.seller !== grantLine.seller ||
      e.amount !== grantLine.amount ||
      e.nonce !== grantLine.nonce ||
      e.fixture !== "isolated-breaker" ||
      e.counterparty !== "in-house" ||
      e.leg !== undefined ||
      e.beneficiary !== undefined ||
      e.scheduled !== undefined ||
      e.receiptLineCount !== undefined ||
      link.loanId !== undefined ||
      link.applicationId !== undefined
    )
      throw Error("Isolated seed capital grant differs from confirmed receipt");
  }
  if (
    !Object.hasOwn(kinds, kind) ||
    (e.fixture !== undefined &&
      (e.fixture !== "isolated-breaker" ||
        e.counterparty !== "in-house" ||
        ![
          "network",
          "gasFunding",
          "reserve",
          "capital",
          "capitalGrant",
          "draw",
          "loss",
        ].includes(kind))) ||
    (e.receiptLineCount !== undefined &&
      (!Number.isSafeInteger(e.receiptLineCount) ||
        e.receiptLineCount < 2 ||
        e.receiptLineCount > 1000)) ||
    (e.scheduled !== undefined &&
      (e.scheduled !== true || e.nonce === undefined)) ||
    (e.beneficiary !== undefined && !account.test(e.beneficiary)) ||
    (e.nonce !== undefined &&
      (!Number.isSafeInteger(e.nonce) || e.nonce < 0)) ||
    (e.leg !== undefined &&
      (!Number.isSafeInteger(e.leg) ||
        e.leg < 0 ||
        e.leg > 999 ||
        e.nonce === undefined)) ||
    (["draw", "principal", "loss", "sponsor", "retained", "earned"].includes(
      kind,
    ) &&
      !link.loanId) ||
    (["risk", "application"].includes(kind) && !link.applicationId) ||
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
      (kind === "risk" || kind === "application" ? "payment" : kind) +
      (e.leg === undefined ? "" : ":leg" + e.leg),
    ...link,
    body: {
      schema: "heirloan-books-v1",
      kind,
      ...(e.fixture ? { fixture: e.fixture } : {}),
      asset: kinds[kind],
      ...(e.receiptLineCount === undefined
        ? {}
        : { receiptLineCount: e.receiptLineCount }),
      ...(e.scheduled ? { scheduled: true as const } : {}),
      ...(e.beneficiary === undefined ? {} : { beneficiary: e.beneficiary }),
      ...(e.nonce === undefined ? {} : { nonce: e.nonce }),
      ...(e.leg === undefined ? {} : { leg: e.leg }),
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
export function receiptNonce(b: Evidence) {
  const stored = historic.lines.find(
    (l) => l.timestamp === b.timestamp && l.transactionId === b.transactionId,
  );
  return (
    b.nonce ??
    (stored
      ? (historic.receiptNonces as Record<string, number>)[b.timestamp]!
      : 0)
  );
}
export type Balances = Record<string, { USDC: number; HBAR: number }>;
export function replayBooks(
  records: readonly Book[],
  opening: Balances = {},
  closing?: Balances,
  isolatedVault?: string,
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
  const nativeReceipts = new Map<string, string>();
  const timestamps = new Map<string, string>();
  const legs = new Map<string, string>();
  const affiliations = new Map<string, Counterparty>(
    Object.values(historic.accounts).map((id) => [id, "in-house"]),
  );
  const loans = new Map<
    string,
    { debt: number; drawn: boolean; borrower: string }
  >();

  const chronological = [...records].sort((a, b) =>
    a.body.timestamp
      .padStart(21, "0")
      .localeCompare(b.body.timestamp.padStart(21, "0")),
  );
  let claimIncome = 0,
    prefundCost = 0,
    riskCost = 0,
    lossCost = 0,
    independentInterest = 0;
  const seed = historic.accounts.seed,
    vault = isolatedVault ?? historic.accounts.vault;
  if (
    isolatedVault !== undefined &&
    (!account.test(isolatedVault) || isolatedVault === historic.accounts.vault)
  )
    throw Error("Invalid isolated fixture vault");
  const scope = new Set(Object.keys(opening));
  let outsideFees = 0,
    inHouseFees = 0,
    unverifiedFees = 0;
  const checkInteger = (n: number) => {
    if (!Number.isSafeInteger(n)) throw Error("Ledger precision exceeded");
    return n;
  };
  for (const r of chronological) {
    const { body: b, applicationId, loanId } = r;
    if ((b.fixture === "isolated-breaker") !== (isolatedVault !== undefined))
      throw Error("Wrong accounting perimeter");
    if (
      isolatedVault &&
      ["reserve", "capital"].includes(b.kind) &&
      ![b.payer, b.seller].includes(isolatedVault)
    )
      throw Error("Movement outside isolated vault");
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
    const nonce = receiptNonce(b);
    const native =
      b.transactionId + (b.scheduled ? ":scheduled:" : ":") + nonce;
    if (
      (nativeReceipts.has(native) &&
        nativeReceipts.get(native) !== b.timestamp) ||
      (timestamps.has(b.timestamp) && timestamps.get(b.timestamp) !== native)
    )
      throw Error(
        "Settlement transaction nonce used twice or timestamp conflicts",
      );
    nativeReceipts.set(native, b.timestamp);
    timestamps.set(b.timestamp, native);
    const leg =
      native +
      ":" +
      (b.kind === "risk" || b.kind === "application" ? "payment" : b.kind) +
      ":" +
      (b.leg ?? 0);
    if (legs.has(leg)) throw Error("Receipt leg reused");
    legs.set(leg, r.id);
    if (
      closing &&
      [b.payer, b.seller].some((a) => a !== "network" && !scope.has(a))
    )
      throw Error("Incomplete closing balance scope");
    const applicant =
      b.kind === "application"
        ? b.payer
        : b.kind === "risk"
          ? b.seller
          : ["sponsor", "retained", "earned", "principal"].includes(b.kind)
            ? b.payer
            : ["draw", "loss", "prefund", "applicationSubsidy"].includes(b.kind)
              ? b.seller
              : null;
    if (applicant) {
      const previous = affiliations.get(applicant);
      if (previous && previous !== b.counterparty)
        throw Error("Conflicting counterparty affiliation");
      affiliations.set(applicant, b.counterparty);
    }
    if (["draw", "principal", "loss"].includes(b.kind)) {
      const borrower = b.kind === "principal" ? b.payer : b.seller;
      if ((b.kind === "principal" ? b.seller : b.payer) !== vault)
        throw Error("Loan movement does not reference the product vault");
      const loan = loans.get(loanId!) ?? { debt: 0, drawn: false, borrower };
      if (loan.borrower !== borrower) throw Error("Loan borrower differs");
      if (b.kind === "draw") {
        if (loan.drawn) throw Error("Loan drawn twice");
        loan.drawn = true;
        loan.debt = b.amount;
      } else {
        if (!loan.drawn || b.amount > loan.debt)
          throw Error("Reduction exceeds prior loan receivable");
        loan.debt -= b.amount;
      }
      loans.set(loanId!, loan);
    }
    if (b.kind === "application" && b.seller !== seed)
      throw Error("Application fee did not reach the underwriter");
    if (b.kind === "risk" && b.payer !== seed)
      throw Error("Risk cost was not paid by the underwriter");
    if (b.kind === "applicationSubsidy" && b.payer !== seed)
      throw Error("Subsidy was not paid by the underwriter");
    if (["sponsor", "earned", "retained"].includes(b.kind)) {
      if (b.seller !== vault || loans.get(loanId!)?.borrower !== b.payer)
        throw Error("Premium has no matching loan borrower or vault");
      const historical = historic.lines.some(
        (l) =>
          l.transactionId === b.transactionId &&
          l.timestamp === b.timestamp &&
          l.kind === b.kind &&
          l.amount === b.amount,
      );
      const beneficiary = b.beneficiary ?? (historical ? seed : undefined);
      if (b.kind !== "earned" && !beneficiary)
        throw Error("Missing premium beneficiary");
      if (b.kind !== "earned" && beneficiary === seed) {
        claimIncome = checkInteger(claimIncome + b.amount);
        if (b.counterparty === "independent")
          independentInterest = checkInteger(independentInterest + b.amount);
      }
    }
    if (b.kind === "prefund" && b.payer !== seed && b.beneficiary !== b.payer)
      throw Error("Non-seed prefund must identify its actual donor");
    if (b.kind === "prefund" && b.payer === seed)
      prefundCost = checkInteger(prefundCost + b.amount);
    if (b.kind === "risk") riskCost = checkInteger(riskCost + b.amount);
    if (b.kind === "loss") {
      if (!b.beneficiary) throw Error("Missing loss beneficiary");
      if (b.beneficiary === seed && b.seller !== seed)
        lossCost = checkInteger(lossCost + b.amount);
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
    loanClaimIncome: checkInteger(claimIncome - lossCost),
    independentInterest,
    confirmedOutsideRevenue: checkInteger(outsideFees + independentInterest),
    underwriterNetUSDC: checkInteger(
      claimIncome +
        totals.application -
        prefundCost -
        totals.applicationSubsidy -
        riskCost -
        lossCost,
    ),
    receivableByLoan: Object.fromEntries(
      [...loans].map(([id, loan]) => [id, loan.debt]),
    ),
    networkCostTinybars: totals.network,
  };
}
