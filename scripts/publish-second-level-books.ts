// Verify using the public reader and live native receipts before signing any HCS envelopes.
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { Wallet } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import evidence from "../agent/data/second-level-loan.json";
import { book, replayBooks, type Book } from "../agent/src/books";
import { messagesFor, type JournalRecord } from "../agent/src/journal";
import {
  prepareHcs,
  hcsReceipt,
  verifyTopic,
  verifyMessage,
  broadcastHcs,
  type PreparedHcs,
} from "../agent/src/hcs";
import { readPublicBooks, topic, mirror } from "../web/lib/books";
import { check, existing, record } from "./fixture-transactions";
const funder = "0.0.10499114",
  borrower = "0.0.11740754",
  link = { loanId: "2" };
const activation = {
  payer: funder,
  transactionId: evidence.activation.transactionId,
  timestamp: "1796450708.997400104",
  nonce: 0,
  counterparty: "in-house" as const,
};
const pre = [
  book(
    "gasFunding",
    { ...activation, seller: borrower, amount: 1250000000 },
    link,
  ),
  book(
    "network",
    { ...activation, seller: "network", amount: 115492640 },
    link,
  ),
  book(
    "network",
    {
      ...activation,
      payer: borrower,
      transactionId: "0.0.7314364-1796450920-222985518",
      timestamp: "1796450925.479010104",
      seller: "network",
      amount: 138032720,
    },
    link,
  ),
  book(
    "network",
    {
      ...activation,
      transactionId: evidence.nativeGrant.transactionId,
      timestamp: "1796450996.039107104",
      seller: "network",
      amount: 7002640,
    },
    link,
  ),
  ...(evidence.prefundBooks as Book[]),
];
export function stageRecords(): JournalRecord[] {
  const window = evidence.books as Book[];
  const { opening, closing } = evidence.cashWindow;
  const result = replayBooks(window, opening, closing);
  check(
    result.underwriterNetUSDC === 40 && result.confirmedOutsideRevenue === 0,
    "Window income mismatch",
  );
  const lines = [...pre, ...window];
  const fees = lines
    .filter((l) => l.body.kind === "network")
    .reduce((n, l) => n + l.body.amount, 0);
  check(
    fees === Number(evidence.feesSpentTinybars),
    "Missing stage network expense",
  );
  const counts = new Map<string, number>();
  for (const {
    body: { timestamp },
  } of lines)
    counts.set(timestamp, (counts.get(timestamp) ?? 0) + 1);
  return [
    ...lines.map((l) => {
      const count = counts.get(l.body.timestamp)!;
      return book(
        l.body.kind,
        { ...l.body, ...(count > 1 ? { receiptLineCount: count } : {}) },
        link,
      );
    }),
    evidence.outcome as JournalRecord,
  ];
}
const path = "/api/v1/topics/" + topic + "/messages";
type Row = {
  sequence_number: number;
  topic_id: string;
  consensus_timestamp: string;
  message: string;
};
async function preview(records: JournalRecord[]) {
  const rows: Row[] = [];
  let next: string | null = mirror + path + "?limit=100&order=asc";
  while (next) {
    const u = new URL(next, mirror);
    check(
      u.origin === mirror && u.pathname === path && rows.length < 10000,
      "Unexpected topic cursor",
    );
    const r = await fetch(u, { redirect: "error" });
    check(r.ok, "Topic messages unavailable");
    const p = (await r.json()) as {
      messages: Row[];
      links: { next: string | null };
    };
    rows.push(...p.messages);
    next = p.links.next;
  }
  const publicCount = rows.length;
  const overlay = async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.origin !== mirror || u.pathname !== path) return fetch(input, init);
    if (u.searchParams.get("order") === "desc")
      return Response.json({ messages: rows.slice(-1), links: { next: null } });
    const offset = Number(u.searchParams.get("offset") ?? 0);
    return Response.json({
      messages: rows.slice(offset, offset + 100),
      links: {
        next:
          offset + 100 < rows.length
            ? path + "?offset=" + (offset + 100)
            : null,
      },
    });
  };
  const current = await readPublicBooks(overlay as typeof fetch);
  const seen = new Map(current.all.map((e) => [e.record.id, e.record]));
  for (const rec of records) {
    const old = seen.get(rec.id);
    if (old) {
      check(
        JSON.stringify(old) === JSON.stringify(rec),
        "Existing HCS record differs: " + rec.id,
      );
      continue;
    }
    for (const msg of await messagesFor(rec)) {
      const seq = rows.length + 1;
      rows.push({
        sequence_number: seq,
        topic_id: topic,
        consensus_timestamp: "2000000000." + String(seq).padStart(9, "0"),
        message: Buffer.from(msg).toString("base64"),
      });
    }
  }
  const result = await readPublicBooks(overlay as typeof fetch);
  check(
    result.reconciled &&
      result.incomplete === 0 &&
      result.entries.filter((e) => e.record.loanId === "2").length ===
        records.length - 1,
    "Incomplete projected stage records",
  );
  console.log(
    JSON.stringify({
      existingMessages: publicCount,
      projectedMessages: rows.length,
      verifiedRecords: records.length,
      confirmedOutsideRevenue: result.totals.confirmedOutsideRevenue,
    }),
  );
  return seen;
}
async function main() {
  const mode = process.argv[2];
  check(
    mode === "--verify" || mode === "--testnet",
    "Use --verify or --testnet",
  );
  const records = stageRecords();
  const seen = await preview(records);
  if (mode === "--verify") return;
  const home = process.env.HEIRLOAN_FIXTURE_HOME;
  check(home && resolve(home) === home, "Require absolute fixture home");
  const seed = join(home, ".env-underwriter");
  const wallet = await Wallet.fromEncryptedJson(
    await readFile(join(seed, "wallet.json"), "utf8"),
    await readFile(join(seed, "password"), "utf8"),
  );
  check(
    wallet.address === "0x27948195325941D2Cb528c075338335EdF02c79C",
    "Unexpected topic signer",
  );
  const signer = privateKeyToAccount(wallet.privateKey as Hex),
    dir = join(home, ".env-second-level", "hcs");
  await verifyTopic(topic, signer);
  for (const [index, rec] of records.entries()) {
    const messages = await messagesFor(rec);
    for (const [part, message] of messages.entries()) {
      const key = "message-" + index + "-" + part;
      let prepared = await existing<PreparedHcs>(join(dir, key + ".json"));
      if (seen.has(rec.id) && !prepared) continue;
      if (!prepared)
        prepared = await record(
          dir,
          key,
          await prepareHcs("0.0.11736783", signer, {
            type: "submit",
            topic,
            message,
          }),
        );
      let receipt = await hcsReceipt(prepared.id);
      if (!receipt) {
        await broadcastHcs(prepared);
        for (let i = 0; i < 30 && !receipt; i++) {
          await Bun.sleep(2000);
          receipt = await hcsReceipt(prepared.id);
        }
      }
      check(receipt, "Awaiting original HCS receipt " + prepared.id);
      const sequence = await verifyMessage(
        topic,
        receipt.consensus_timestamp,
        message,
      );
      const line = {
        recordId: rec.id,
        sequence,
        topic,
        transactionId: prepared.id,
        timestamp: receipt.consensus_timestamp,
        feeTinybars: receipt.charged_tx_fee,
      };
      await record(dir, "receipt-" + index + "-" + part, line);
      console.log(JSON.stringify(line));
    }
  }
  const live = await readPublicBooks();
  const all = new Map(live.all.map((e) => [e.record.id, e.record]));
  check(
    records.every((r) => JSON.stringify(all.get(r.id)) === JSON.stringify(r)),
    "Awaiting public topic replay",
  );
}
if (import.meta.main) await main();
