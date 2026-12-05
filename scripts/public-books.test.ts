import { expect, test } from "bun:test";
import {
  messagesFor,
  readRecord,
  type JournalRecord,
} from "../agent/src/journal";
import {
  applicationPaymentBook,
  book,
  isolatedCapitalGrantBooks,
  isolatedDiamond,
} from "../agent/src/books";
import { firstLoanBooks } from "./first-loan-books";
import { readPublicBooks, topic, mirror } from "../web/lib/books";
const path = "/api/v1/topics/" + topic + "/messages";
const row = (n: number, message: string) => ({
  topic_id: topic,
  consensus_timestamp: "1796432101." + String(n).padStart(9, "0"),
  sequence_number: n,
  message: btoa(message),
});
const history = firstLoanBooks.map((r, i) => row(i + 1, JSON.stringify(r)));
function fixture(
  rows: typeof history,
  options: { size?: number; corruptLink?: boolean; receipt?: unknown } = {},
) {
  let reads = 0;
  const request = (async (input: URL | string | Request) => {
    const u = new URL(String(input));
    expect(u.origin).toBe(mirror);
    if (u.pathname.startsWith("/api/v1/transactions/"))
      return Response.json(options.receipt);
    expect(u.pathname).toBe(path);
    const index = Number(u.searchParams.get("cursor") ?? 0);
    if (u.searchParams.get("order") === "desc")
      return Response.json({ messages: rows.slice(-1), links: { next: null } });
    reads++;
    const msgs = rows.slice(index, index + (options.size ?? 100)),
      end = index + msgs.length;
    return Response.json({
      messages: msgs,
      links: {
        next:
          end >= rows.length
            ? null
            : options.corruptLink
              ? "https://wrong.example/o"
              : path + "?cursor=" + end,
      },
    });
  }) as typeof fetch;
  return { request, reads: () => reads };
}
test("paginated HCS replay matches published first-loan records, excludes incomplete snapshots", async () => {
  const f = fixture(history, { size: 3 }),
    r = await readPublicBooks(f.request);
  expect(r.reconciled).toBe(true);
  expect(r.entries.length).toBe(22);
  expect(r.totals.underwriterNetUSDC).toBe(-400);
  expect(f.reads()).toBe(8);
  expect(
    (await readPublicBooks(fixture(history.slice(0, 10)).request)).reconciled,
  ).toBe(false);
  await expect(
    readPublicBooks(fixture(history, { size: 2, corruptLink: true }).request),
  ).rejects.toThrow("pagination");
  await expect(
    readPublicBooks(
      fixture([...history.slice(0, 3), ...history.slice(4)]).request,
    ),
  ).rejects.toThrow("sequence");
  const altered = structuredClone(firstLoanBooks[3]!);
  altered.body.amount++;
  await expect(
    readPublicBooks(
      fixture([...history, row(23, JSON.stringify(altered))]).request,
    ),
  ).rejects.toThrow("Conflicting");
});
test("interleaved HCS chunks require matching digest; retries stay idempotent", async () => {
  const r: JournalRecord = {
    v: 1,
    type: "decision",
    id: "app:decision",
    applicationId: "abc",
    body: { detail: "x".repeat(2560) },
  };
  const parts = await messagesFor(r);
  const text = [...parts.slice(1), parts[1]!, parts[0]!];
  const valid = await readPublicBooks(
    fixture(
      text.map((s, i) => row(i + 1, s)),
      { size: 2 },
    ).request,
  );
  expect(valid.decisions.length).toBe(1);
  expect(valid.incomplete).toBe(0);
  expect(
    (await readPublicBooks(fixture([row(1, parts[0]!)]).request)).incomplete,
  ).toBe(1);
  const changed = JSON.parse(parts[1]!);
  changed.data = btoa("tampered");
  await expect(
    readPublicBooks(
      fixture(
        parts.map((s, i) => row(i + 1, i === 1 ? JSON.stringify(changed) : s)),
      ).request,
    ),
  ).rejects.toThrow("digest");
});
test("published application cash requires its exact native receipt, memo, amount and account", async () => {
  const id = "0x" + "2".repeat(64),
    ts = "1796440000.000000001";
  const b = applicationPaymentBook({
    applicationId: id,
    amount: 500,
    payer: "0.0.800",
    seller: "0.0.11736783",
    counterparty: "unverified",
    transactionId: "0.0.3-1796440000-000000000",
    timestamp: ts,
  });
  const receipt = {
    transactions: [
      {
        transaction_id: b.body.transactionId,
        consensus_timestamp: ts,
        nonce: 0,
        result: "SUCCESS",
        name: "CRYPTOTRANSFER",
        memo_base64: btoa("heirloan:apply:" + id),
        charged_tx_fee: 10,
        transfers: [],
        token_transfers: [
          { account: b.body.payer, token_id: "0.0.429274", amount: -500 },
          { account: b.body.seller, token_id: "0.0.429274", amount: 500 },
        ],
      },
    ],
  };
  const rows = [...history, row(23, JSON.stringify(b))];
  const r = await readPublicBooks(fixture(rows, { receipt }).request);
  expect(r.totals.unverifiedFees).toBe(500);
  expect(r.totals.outsideFees).toBe(0);
  receipt.transactions[0]!.token_transfers[0]!.amount = -501;
  await expect(
    readPublicBooks(fixture(rows, { receipt }).request),
  ).rejects.toThrow("movement");
});

test("journal creation and submission expenses use distinct successful Mirror receipts", async () => {
  const { readJournalCosts, topicCreation } = await import("../web/lib/books");
  const times = ["1796433095.909094104", "1796434000.000000001"];
  const base = {
    nonce: 0,
    result: "SUCCESS",
    entity_id: topic,
    transaction_id: "0.0.11736783-1796433091-000000000",
  };
  let omit = false;
  const stub = (async (url: string) => {
    const isCreate =
      new URL(url).searchParams.get("timestamp") === topicCreation;
    const rows = isCreate
      ? [
          {
            ...base,
            consensus_timestamp: topicCreation,
            name: "CONSENSUSCREATETOPIC",
            charged_tx_fee: 68069913,
          },
        ]
      : times.slice(0, omit ? 1 : 2).map((ts, i) => ({
          ...base,
          consensus_timestamp: ts,
          name: "CONSENSUSSUBMITMESSAGE",
          charged_tx_fee: 100 + i,
        }));
    return Response.json({ transactions: rows, links: { next: null } });
  }) as typeof fetch;
  expect(await readJournalCosts(times, stub)).toEqual({
    creation: 68069913,
    submissions: 201,
    messageCount: 2,
  });
  omit = true;
  await expect(readJournalCosts(times, stub)).rejects.toThrow("missing");
});

test("scheduled loan expense needs the correct native receipt class and exact payer debit", async () => {
  const amount = 6229140,
    payer = "0.0.11737219",
    timestamp = "1796438725.027004208",
    transactionId = "0.0.7314364-1796431514-002569833";
  const fee = book(
    "network",
    {
      amount,
      payer,
      seller: "network",
      transactionId,
      timestamp,
      nonce: 54,
      scheduled: true,
      counterparty: "in-house",
    },
    { loanId: "1" },
  );
  const messages = await messagesFor(fee);
  expect(await readRecord(messages)).toEqual(fee);
  const rows = [...history, row(history.length + 1, messages[0]!)];
  const native = {
    transaction_id: transactionId,
    consensus_timestamp: timestamp,
    nonce: 54,
    scheduled: true,
    result: "SUCCESS",
    name: "CONTRACTCALL",
    memo_base64: "",
    charged_tx_fee: amount,
    token_transfers: [],
    transfers: [{ account: payer, amount: -amount }],
  };
  const replay = (n: typeof native) =>
    readPublicBooks(fixture(rows, { receipt: { transactions: [n] } }).request);
  expect((await replay(native)).laterNetworkFees).toBe(amount);
  await expect(replay({ ...native, scheduled: false })).rejects.toThrow();
  await expect(replay({ ...native, transfers: [] })).rejects.toThrow();
});

test("refund and fee on one receipt reconcile only when every announced line is present", async () => {
  const timestamp = "1796450594.417858104",
    transactionId = "0.0.7314364-1796450588-483984187",
    payer = "0.0.11737219",
    seed = "0.0.11736783";
  const evidence = {
    timestamp,
    transactionId,
    receiptLineCount: 2,
    counterparty: "in-house" as const,
  };
  const reserve = book(
    "reserve",
    { ...evidence, payer, seller: seed, amount: 293770860 },
    { loanId: "1" },
  );
  const fee = book(
    "network",
    { ...evidence, payer: seed, seller: "network", amount: 6217940 },
    { loanId: "1" },
  );
  const rows = [...history, row(history.length + 1, JSON.stringify(reserve))];
  const first = await readPublicBooks(fixture(rows).request);
  expect(first.incomplete).toBe(1);
  expect(first.entries.length).toBe(history.length);
  const transaction = {
    transaction_id: transactionId,
    consensus_timestamp: timestamp,
    nonce: 0,
    result: "SUCCESS",
    name: "ETHEREUMTRANSACTION",
    memo_base64: "",
    charged_tx_fee: 6217940,
    token_transfers: [],
    transfers: [
      { account: payer, amount: -293770860 },
      { account: seed, amount: 287552920 },
      { account: "0.0.802", amount: 6217940 },
    ],
  };
  const full = await readPublicBooks(
    fixture([...rows, row(history.length + 2, JSON.stringify(fee))], {
      receipt: { transactions: [transaction] },
    }).request,
  );
  expect(full.incomplete).toBe(0);
  expect(full.laterNetworkFees).toBe(6217940);
});

test("isolated fixture HBAR expenses have their own deployment identity and operating totals", async () => {
  const address = "0x34ef74aa32727e6f1579458fe59646f1ed9af698",
    timestamp = "1796459800.000000001",
    transactionId = "0.0.7314364-1796459799-000000001";
  const payer = "0.0.11736783",
    amount = 500;
  const b = book("network", {
    fixture: "isolated-breaker",
    payer,
    seller: "network",
    amount,
    timestamp,
    transactionId,
    nonce: 0,
    counterparty: "in-house",
  });
  const receipt = {
    transaction_id: transactionId,
    consensus_timestamp: timestamp,
    nonce: 0,
    result: "SUCCESS",
    name: "ETHEREUMTRANSACTION",
    memo_base64: "",
    charged_tx_fee: amount,
    token_transfers: [],
    transfers: [{ account: payer, amount: -amount }],
  };
  const fallback = fixture(
    [...history, row(history.length + 1, JSON.stringify(b))],
    { receipt: { transactions: [receipt] } },
  ).request;
  const read = (alias: string) =>
    readPublicBooks((async (input, init) =>
      new URL(String(input)).pathname === "/api/v1/contracts/" + address
        ? Response.json({ contract_id: "0.0.12999999", evm_address: alias })
        : fallback(input, init)) as typeof fetch);
  const d = await read(address);
  expect(d.isolatedTotals?.networkCostTinybars).toBe(amount);
  expect(d.laterNetworkFees).toBe(0);
  expect(d.totals.networkCostTinybars).toBe(
    (await readPublicBooks(fixture(history).request)).totals
      .networkCostTinybars,
  );
  await expect(read(payer)).rejects.toThrow("deployment identity");
});

test("both native grant receipts must arrive and reconcile before isolated totals change", async () => {
  const pair = isolatedCapitalGrantBooks();
  const receipts = pair.map(({ body: b }) => ({
    transaction_id: b.transactionId,
    consensus_timestamp: b.timestamp,
    nonce: b.nonce,
    result: "SUCCESS",
    scheduled: false,
    name: b.kind === "network" ? "ETHEREUMTRANSACTION" : "CRYPTOTRANSFER",
    charged_tx_fee: b.kind === "network" ? b.amount : 0,
    token_transfers:
      b.kind === "capitalGrant"
        ? [
            { account: b.payer, amount: -b.amount, token_id: "0.0.429274" },
            { account: b.seller, amount: b.amount, token_id: "0.0.429274" },
          ]
        : [],
    transfers:
      b.kind === "network" ? [{ account: b.payer, amount: -b.amount }] : [],
  }));
  async function read(parts: typeof pair) {
    const f = fixture(
      [
        ...history,
        ...parts.map((p, i) => row(history.length + i + 1, JSON.stringify(p))),
      ],
      { receipt: { transactions: receipts } },
    );
    return readPublicBooks((async (input, init) =>
      new URL(String(input)).pathname === "/api/v1/contracts/" + isolatedDiamond
        ? Response.json({
            contract_id: "0.0.11742863",
            evm_address: isolatedDiamond,
          })
        : f.request(input, init)) as typeof fetch);
  }
  for (const part of pair) {
    const partial = await read([part]);
    expect(partial.incomplete).toBe(1);
    expect(partial.isolatedTotals?.totals.capitalGrant).toBe(0);
  }
  const complete = await read(pair);
  expect(complete.incomplete).toBe(0);
  expect(complete.isolatedTotals?.totals.capitalGrant).toBe(41000);
  expect(complete.laterNetworkFees).toBe(0);
  receipts[1]!.token_transfers[0]!.amount++;
  await expect(read(pair)).rejects.toThrow("native receipt");
});
