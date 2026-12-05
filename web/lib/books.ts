import { isolatedCapitalGrant, isolatedDiamond } from "../../agent/src/books";
import { readRecord, type JournalRecord } from "../../agent/src/journal";
import { toEventSelector } from "viem";
import { deployment } from "../generated/heirloan";
import {
  book,
  replayBooks,
  receiptNonce,
  type Book,
  type BookKind,
} from "../../agent/src/books";
import period from "../../agent/data/first-loan-books.json";

export const topic = "0.0.11737491";
export const mirror = "https://testnet.mirrornode.hedera.com";
const messagesPath = "/api/v1/topics/" + topic + "/messages";
export const topicLink = "https://hashscan.io/testnet/topic/" + topic;
const stamp = /^\d{1,11}\.\d{9}$/;
export type Entry = {
  record: JournalRecord;
  sequences: number[];
  timestamp: string;
};
type Row = {
  consensus_timestamp: string;
  topic_id: string;
  sequence_number: number;
  message: string;
};
type Page = { messages: Row[]; links: { next: string | null } };
export function messageLink(sequence: number) {
  return mirror + messagesPath + "/" + sequence;
}
export function utc(ts: string) {
  return new Date(Number(ts.split(".")[0]) * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(".000Z", " UTC");
}
export function units(amount: number, asset: "USDC" | "HBAR") {
  const digits = asset === "USDC" ? 6 : 8,
    scale = 10 ** digits,
    n = Math.abs(amount);
  return (
    (amount < 0 ? "−" : "") +
    Math.floor(n / scale).toLocaleString("en-US") +
    "." +
    String(n % scale).padStart(digits, "0")
  );
}
export async function readPublicBooks(request = fetch) {
  async function page(query: string): Promise<Page> {
    const res = await request(mirror + messagesPath + "?" + query, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw Error("Mirror journal unavailable");
    const p = (await res.json()) as Page;
    if (
      !Array.isArray(p.messages) ||
      p.messages.length > 100 ||
      !p.links ||
      !(p.links.next === null || typeof p.links.next === "string")
    )
      throw Error("Invalid Mirror page");
    if (typeof p.links.next === "string") {
      const next = new URL(p.links.next, mirror);
      if (
        next.origin !== mirror ||
        next.pathname !== messagesPath ||
        next.username ||
        next.password ||
        next.hash
      )
        throw Error("Unexpected Mirror pagination link");
    }
    return p;
  }
  const tip = (await page("limit=1&order=desc")).messages[0];
  const cutoff = tip?.sequence_number ?? 0;
  if (
    tip &&
    (tip.topic_id !== topic ||
      !Number.isSafeInteger(cutoff) ||
      cutoff < 1 ||
      !stamp.test(tip.consensus_timestamp))
  )
    throw Error("Invalid journal tip");
  if (cutoff > 10000) throw Error("Journal exceeds current replay capacity");
  const records = new Map<string, Entry>();
  const chunks = new Map<
    string,
    {
      count: number;
      hash: string;
      parts: Map<number, { text: string; seq: number }>;
    }
  >();
  let last = 0;
  const submissionTimes: string[] = [];
  function add(record: JournalRecord, sequences: number[], timestamp: string) {
    const existing = records.get(record.id);
    if (existing && JSON.stringify(existing.record) !== JSON.stringify(record))
      throw Error("Conflicting journal records");
    if (!existing) records.set(record.id, { record, sequences, timestamp });
  }
  let cursor = "limit=100&order=asc";
  while (last < cutoff) {
    // page() verifies the next origin and exact topic path. The pinned sequence bounds every replay.
    const p = await page(cursor);
    if (!p.messages.length) throw Error("Incomplete journal page");
    for (const row of p.messages) {
      if (last === cutoff) break;
      if (
        row.topic_id !== topic ||
        row.sequence_number !== last + 1 ||
        !stamp.test(row.consensus_timestamp) ||
        typeof row.message !== "string" ||
        row.message.length > 1368
      )
        throw Error("Invalid journal sequence");
      const bytes = Uint8Array.from(atob(row.message), (c) => c.charCodeAt(0));
      if (bytes.length > 1024) throw Error("Oversized journal message");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const item = JSON.parse(text);
      last = row.sequence_number;
      submissionTimes.push(row.consensus_timestamp);
      if (item.type !== "chunk") {
        add(await readRecord([text]), [last], row.consensus_timestamp);
        continue;
      }
      if (
        item.v !== 1 ||
        typeof item.id !== "string" ||
        !/^[-a-zA-Z0-9:.@_]{1,160}$/.test(item.id) ||
        !/^[0-9a-f]{64}$/.test(item.hash) ||
        !Number.isInteger(item.count) ||
        item.count < 1 ||
        item.count > 69 ||
        !Number.isInteger(item.index) ||
        item.index < 0 ||
        item.index >= item.count
      )
        throw Error("Invalid journal chunk");
      const group = chunks.get(item.id) ?? {
        count: item.count,
        hash: item.hash,
        parts: new Map<number, { text: string; seq: number }>(),
      };
      if (group.hash !== item.hash || group.count !== item.count)
        throw Error("Conflicting chunk set");
      const old = group.parts.get(item.index);
      if (old && old.text !== text) throw Error("Conflicting chunk retry");
      if (!old) group.parts.set(item.index, { text, seq: last });
      chunks.set(item.id, group);
      if (!old && group.parts.size === group.count) {
        const parts = Array.from(group.parts.values());
        add(
          await readRecord(parts.map((p) => p.text)),
          parts.map((p) => p.seq).sort((a, b) => a - b),
          row.consensus_timestamp,
        );
      }
    }
    if (last < cutoff) {
      if (!p.links.next) throw Error("Missing journal tail");
      cursor = new URL(p.links.next, mirror).searchParams.toString();
    }
  }
  const all = Array.from(records.values());
  const posted = all.filter((e) => e.record.type === "book");
  const receipts = new Map<
    string,
    { count: number; expected: number; fixture?: string }
  >();
  for (const entry of posted) {
    const r = entry.record as Book;
    const b = r.body;
    const envelope = book(b.kind, b, {
      ...(r.applicationId ? { applicationId: r.applicationId } : {}),
      ...(r.loanId ? { loanId: r.loanId } : {}),
    });
    if (
      envelope.id !== r.id ||
      b.schema !== envelope.body.schema ||
      b.asset !== envelope.body.asset
    )
      throw Error("Invalid published book envelope");
    const count = b.receiptLineCount ?? 0;
    const group = receipts.get(b.timestamp) ?? {
      count: 0,
      expected: count,
      fixture: b.fixture,
    };
    if (
      group.fixture !== b.fixture ||
      group.expected !== count ||
      (count && group.count >= count)
    )
      throw Error("Conflicting receipt line count");
    group.count++;
    receipts.set(b.timestamp, group);
  }
  const pending = new Set(
    [...receipts].filter(([, g]) => g.count < g.expected).map(([ts]) => ts),
  );
  const grantRows = isolatedCapitalGrant.lines.filter((line) =>
    receipts.has(line.timestamp),
  );
  if (grantRows.length === 1) pending.add(grantRows[0]!.timestamp);
  const entries = posted.filter(
    (e) => !pending.has((e.record as Book).body.timestamp),
  );
  const lines = entries.map((e) => e.record as Book);
  const books = lines.filter((l) => l.body.fixture === undefined);
  const isolated = lines.filter((l) => l.body.fixture === "isolated-breaker");
  let isolatedTotals: ReturnType<typeof replayBooks> | undefined;
  let isolatedVault: string | undefined;
  if (
    isolated.length ||
    all.some((e) => e.record.body.fixture === "isolated-breaker")
  ) {
    const r = await request(mirror + "/api/v1/contracts/" + isolatedDiamond, {
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error("Isolated deployment identity unavailable");
    const fixture = (await r.json()) as {
      contract_id: string;
      evm_address: string;
    };
    if (fixture.evm_address.toLowerCase() !== isolatedDiamond)
      throw Error("Isolated deployment identity differs");
    isolatedVault = fixture.contract_id;
    if (
      books.some((b) =>
        [b.body.payer, b.body.seller].includes(fixture.contract_id),
      )
    )
      throw Error("Isolated vault used in public books");
    isolatedTotals = replayBooks(isolated, {}, undefined, fixture.contract_id);
  }
  const expected = period.lines.map((l) =>
    book(
      l.kind as BookKind,
      { ...l, counterparty: "in-house" },
      { loanId: "1" },
    ),
  );
  const ids = new Map(books.map((b) => [b.id, b]));
  const historic = expected.flatMap((line) => {
    const got = ids.get(line.id);
    if (!got) return [];
    // A changed historical statement should be investigated even if its aggregate balances happen to agree.
    const canon = book(got.body.kind, got.body, { loanId: got.loanId });
    if (
      got.body.schema !== line.body.schema ||
      got.body.asset !== line.body.asset ||
      got.applicationId !== undefined ||
      JSON.stringify(canon) !== JSON.stringify(line)
    )
      throw Error("Historical journal differs from verified evidence");
    return [got];
  });
  const reconciled = historic.length === expected.length;
  if (reconciled) replayBooks(historic, period.opening, period.closing);
  const historicalIds = new Set(expected.map((l) => l.id));
  await checkPublishedSettlements(
    lines.filter((l) => !historicalIds.has(l.id)),
    request,
  );
  const totals = replayBooks(reconciled ? books : []);
  const throughClose = replayBooks(
    reconciled
      ? books.filter(
          (b) =>
            b.body.timestamp.padStart(21, "0") <= period.end.padStart(21, "0"),
        )
      : [],
  );
  const laterNetUSDC =
    totals.underwriterNetUSDC - throughClose.underwriterNetUSDC;
  const laterNetworkFees =
    totals.networkCostTinybars - throughClose.networkCostTinybars;
  const incomplete =
    pending.size +
    Array.from(chunks.values()).filter((g) => g.parts.size < g.count).length;
  const outcomes = all.filter(
    (e) =>
      e.record.type === "outcome" &&
      e.record.body.fixture !== "isolated-breaker",
  );
  const isolatedOutcomes = all.filter(
    (e) =>
      e.record.type === "outcome" &&
      e.record.body.fixture === "isolated-breaker",
  );
  if (
    isolatedOutcomes.some(
      (e) =>
        e.record.body.fixtureDiamond !== isolatedDiamond ||
        e.record.body.diamond !== isolatedVault ||
        !isolated.some(
          (l) =>
            l.body.kind === "loss" &&
            l.loanId === e.record.loanId &&
            l.body.timestamp === e.record.body.settlementReceipt &&
            l.body.seller === e.record.body.borrower &&
            String(l.body.amount) === e.record.body.principalBaseUnits,
        ) ||
        e.record.body.affiliation !== "in-house",
    )
  )
    throw Error("Unexpected isolated outcome identity");
  const decisions = all.filter((e) => e.record.type === "decision");
  return {
    all,
    entries,
    totals,
    isolatedTotals,
    isolatedOutcomes,
    decisions,
    outcomes,
    incomplete,
    cutoff,
    tipTimestamp: tip?.consensus_timestamp,
    submissionTimes,
    laterNetUSDC,
    laterNetworkFees,
    asOf: new Date().toISOString(),
    historicCount: historic.length,
    historicTotal: expected.length,
    reconciled,
    period,
  };
}

type Transfer = { account: string; amount: number };
type NativeReceipt = {
  scheduled?: boolean;
  transaction_id: string;
  consensus_timestamp: string;
  nonce: number;
  result: string;
  name: string;
  memo_base64: string;
  charged_tx_fee: number;
  transfers: Transfer[];
  token_transfers: (Transfer & { token_id: string })[];
};
type DefaultLog = {
  address: string;
  timestamp: string;
  topics: string[];
  data: string;
};
export function verifyLossRecord(
  l: Book,
  diamond: string,
  borrower: string,
  beneficiary: string,
  logs: DefaultLog[],
) {
  const loan = BigInt(l.loanId!),
    amount = BigInt(l.body.amount);
  const at = logs.filter(
    (x) =>
      x.address.toLowerCase() === diamond.toLowerCase() &&
      x.timestamp === l.body.timestamp,
  );
  const same = (s: string | undefined, b: bigint) =>
    s !== undefined && /^0x[0-9a-f]{64}$/i.test(s) && BigInt(s) === b;
  const def = at.filter(
    (x) =>
      x.topics[0] === toEventSelector("Defaulted(uint256,address,uint256)") &&
      same(x.topics[1], loan),
  );
  if (
    def.length !== 1 ||
    !same(def[0]!.topics[2], BigInt(borrower)) ||
    !same(def[0]!.data, amount)
  )
    throw Error("Missing default event for receivable");
  const burns = at.filter(
    (x) =>
      x.topics[0] ===
        toEventSelector(
          "LossApplied(uint256,address,address,uint256,uint256,uint256)",
        ) &&
      same(x.topics[1], loan) &&
      same(x.topics[2], BigInt(beneficiary)),
  );
  if (burns.length !== 1 || !/^0x[0-9a-f]{192}$/i.test(burns[0]!.data))
    throw Error("Missing loss beneficiary event");
  const data = burns[0]!.data,
    earned = BigInt("0x" + data.slice(66, 130)),
    base = BigInt("0x" + data.slice(130));
  if (base + earned !== amount)
    throw Error("Loss beneficiary did not absorb the write-down");
  const shares = at.filter(
    (x) =>
      x.topics[0] === toEventSelector("SeedCapitalLoss(address,uint256)") &&
      same(x.topics[1], BigInt(beneficiary)),
  );
  if (
    shares.length !== (base > 0n ? 1 : 0) ||
    (shares.length === 1 && !same(shares[0]!.data, base))
  )
    throw Error("Seed share burn differs from loss event");
}
async function checkPublishedSettlements(lines: Book[], request: typeof fetch) {
  const grouped = new Map<string, Book[]>();
  for (const l of lines) {
    const key =
      l.body.transactionId + (l.body.scheduled ? "?scheduled=true" : "");
    const group = grouped.get(key) ?? [];
    group.push(l);
    grouped.set(key, group);
  }
  const ids = [...grouped.keys()];
  async function get<T>(path: string): Promise<T> {
    const r = await request(mirror + "/api/v1/" + path, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      cache: "force-cache",
    });
    if (!r.ok) throw Error("Underlying settlement unavailable");
    return (await r.json()) as T;
  }
  for (let i = 0; i < ids.length; i += 4)
    await Promise.all(
      ids.slice(i, i + 4).map(async (key) => {
        const records = grouped.get(key)!;
        const { transactionId: id, scheduled } = records[0]!.body;
        const data = await get<{ transactions: NativeReceipt[] }>(
          "transactions/" + key,
        );
        for (const ts of new Set(records.map((r) => r.body.timestamp))) {
          const group = records.filter((r) => r.body.timestamp === ts);
          const row = data.transactions.find(
            (x) =>
              (x.scheduled === true) === (scheduled === true) &&
              x.transaction_id === id &&
              x.consensus_timestamp === ts &&
              x.result === "SUCCESS",
          );
          if (!row || group.some((l) => receiptNonce(l.body) !== row.nonce))
            throw Error("Published receipt nonce or timestamp mismatch");
          const tokens = row.token_transfers.filter(
            (x) => x.token_id === "0.0.429274",
          );
          if (
            tokens.length !== row.token_transfers.length ||
            (tokens.length &&
              !group.some(
                (l) => l.body.asset === "USDC" && l.body.kind !== "loss",
              ))
          )
            throw Error("Unbooked token movement");
          const payments = group.filter((l) =>
            ["application", "risk"].includes(l.body.kind),
          );
          if (payments.length) {
            if (row.name !== "CRYPTOTRANSFER")
              throw Error("Expected native checkout");
            for (const l of payments) {
              if (
                l.body.kind === "application" &&
                atob(row.memo_base64) !== "heirloan:apply:" + l.applicationId
              )
                throw Error("Application memo mismatch");
              if (
                l.body.kind === "risk" &&
                !/^heirloan-risk:[0-9a-f]{64}$/.test(atob(row.memo_base64))
              )
                throw Error("Risk memo mismatch");
            }
          }
          for (const asset of ["USDC", "HBAR"] as const) {
            const forAsset = group.filter(
              (l) => l.body.asset === asset && l.body.kind !== "loss",
            );
            if (!forAsset.length) continue;
            const accounts = new Set(
              forAsset
                .flatMap((l) => [l.body.payer, l.body.seller])
                .filter((a) => a !== "network"),
            );
            if (asset === "USDC")
              for (const transfer of tokens) accounts.add(transfer.account);
            if (
              asset === "HBAR" &&
              forAsset.some((l) => l.body.kind === "network") &&
              forAsset
                .filter((l) => l.body.kind === "network")
                .reduce((n, l) => n + l.body.amount, 0) !== row.charged_tx_fee
            )
              throw Error("Network charge mismatch");
            for (const account of accounts) {
              const expected = forAsset.reduce(
                (n, { body: b }) =>
                  n +
                  (b.seller === account ? b.amount : 0) -
                  (b.payer === account ? b.amount : 0),
                0,
              );
              const observed = (asset === "USDC" ? tokens : row.transfers)
                .filter((x) => x.account === account)
                .reduce((n, x) => n + x.amount, 0);
              if (expected !== observed)
                throw Error("Published movement differs from native receipt");
            }
          }
          for (const l of group.filter((x) => x.body.kind === "loss")) {
            if (!deployment) throw Error("Missing product deployment");
            const diamond =
              l.body.fixture === "isolated-breaker"
                ? isolatedDiamond
                : deployment.diamond.toLowerCase();
            const [borrower, beneficiary, logs] = await Promise.all([
              get<{ evm_address: string }>(
                "accounts/" + l.body.seller + "?transactions=false",
              ),
              get<{ evm_address: string }>(
                "accounts/" + l.body.beneficiary + "?transactions=false",
              ),
              get<{ logs: DefaultLog[]; links: { next: string | null } }>(
                "contracts/" +
                  diamond +
                  "/results/logs?timestamp=" +
                  ts +
                  "&limit=100",
              ),
            ]);
            if (logs.links.next)
              throw Error("Incomplete default event evidence");
            verifyLossRecord(
              l,
              diamond,
              borrower.evm_address,
              beneficiary.evm_address,
              logs.logs,
            );
          }
        }
      }),
    );
}

export const topicCreation = "1796432928.989992104";
type FeeRow = {
  consensus_timestamp: string;
  entity_id: string;
  transaction_id: string;
  charged_tx_fee: number;
  nonce: number;
  result: string;
  name: string;
};
export async function readJournalCosts(
  stamps: readonly string[],
  request = fetch,
) {
  // Fetch each day's submissions together. Pin both ends to the HCS snapshot observed by the caller.
  const payer = period.accounts.seed,
    url = mirror + "/api/v1/transactions",
    checks = new Set(stamps);
  const groups = new Map<number, string[]>();
  for (const ts of stamps) {
    if (!stamp.test(ts)) throw Error("Invalid journal timestamp");
    const day = Math.floor(Number(ts.split(".")[0]) / 86400);
    const g = groups.get(day) ?? [];
    g.push(ts);
    groups.set(day, g);
  }
  async function page(link: string) {
    const next = new URL(link, mirror);
    if (
      next.origin !== mirror ||
      next.pathname !== "/api/v1/transactions" ||
      next.username ||
      next.password ||
      next.hash
    )
      throw Error("Unexpected fee cursor");
    const r = await request(next.href, {
      redirect: "error",
      cache: "force-cache",
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw Error("Journal fee receipts unavailable");
    const data = (await r.json()) as {
      transactions: FeeRow[];
      links: { next: string | null };
    };
    if (
      !Array.isArray(data.transactions) ||
      data.transactions.length > 100 ||
      !data.links ||
      !(typeof data.links.next === "string" || data.links.next === null)
    )
      throw Error("Invalid fee receipts");
    return data;
  }
  function valid(r: FeeRow, name: string) {
    return (
      r.name === name &&
      r.result === "SUCCESS" &&
      r.entity_id === topic &&
      r.nonce === 0 &&
      r.transaction_id.startsWith(payer + "-") &&
      Number.isSafeInteger(r.charged_tx_fee) &&
      r.charged_tx_fee >= 0
    );
  }
  const created = (
    await page(url + "?timestamp=" + topicCreation)
  ).transactions.find(
    (r) =>
      r.consensus_timestamp === topicCreation &&
      valid(r, "CONSENSUSCREATETOPIC"),
  );
  if (!created) throw Error("Missing topic creation receipt");
  let submissions = 0;
  for (const g of groups.values()) {
    let cursor: string | null =
      url +
      "?account.id=" +
      payer +
      "&transactiontype=CONSENSUSSUBMITMESSAGE&timestamp=gte:" +
      g[0] +
      "&timestamp=lte:" +
      g.at(-1) +
      "&order=asc&limit=100";
    const seen = new Set<string>();
    while (cursor) {
      if (seen.has(cursor) || seen.size > 100)
        throw Error("Invalid fee pagination");
      seen.add(cursor);
      const data = await page(cursor);
      cursor = data.links.next;
      for (const r of data.transactions)
        if (
          checks.has(r.consensus_timestamp) &&
          valid(r, "CONSENSUSSUBMITMESSAGE")
        ) {
          submissions += r.charged_tx_fee;
          checks.delete(r.consensus_timestamp);
        }
    }
  }
  if (checks.size || !Number.isSafeInteger(submissions))
    throw Error("Journal fee record missing");
  return {
    creation: created.charged_tx_fee,
    submissions,
    messageCount: stamps.length,
  };
}
