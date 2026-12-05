// Verify using the public reader and live native receipts before signing any HCS envelopes.
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { Wallet } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { messagesFor, type JournalRecord } from "../agent/src/journal";
import {
  prepareHcs,
  verifyPreparedSubmit,
  hcsReceipt,
  verifyTopic,
  verifyMessage,
  broadcastHcs,
  type PreparedHcs,
} from "../agent/src/hcs";
import { readPublicBooks, topic, mirror } from "../web/lib/books";
import { check, existing, record } from "./fixture-transactions";
import { createHash } from "node:crypto";
const path = "/api/v1/topics/" + topic + "/messages";
type Row = {
  sequence_number: number;
  topic_id: string;
  consensus_timestamp: string;
  message: string;
};
export async function preview(records: JournalRecord[]) {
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
      records.every((r) =>
        (r.type === "book" ? result.entries : result.all).some(
          (e) =>
            e.record.id === r.id &&
            JSON.stringify(e.record) === JSON.stringify(r),
        ),
      ),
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
export async function publishVerified(
  records: JournalRecord[],
  mode: string,
  journal: (home: string) => string,
  legacyKeys = false,
  cappedStageFour = false,
) {
  check(
    mode === "--verify" || mode === "--testnet",
    "Use --verify or --testnet",
  );
  const seen = await preview(records);
  const messageCap = 1_500_000;
  let remaining = 0;
  async function checkSeedBudget() {
    const res = await fetch(
      mirror + "/api/v1/accounts/0.0.11736783?transactions=false",
      { redirect: "error", signal: AbortSignal.timeout(12000) },
    );
    check(res.ok, "Could not confirm seed budget");
    const data = (await res.json()) as {
      account: string;
      balance: { balance: number };
    };
    check(
      data.account === "0.0.11736783" &&
        Number.isSafeInteger(data.balance.balance),
      "Invalid seed balance",
    );
    const floor = process.env.HEIRLOAN_HCS_SEED_FLOOR_TINYBARS;
    console.log(
      JSON.stringify({
        remainingMessages: remaining,
        perMessageMaxTinybars: messageCap,
        batchMaxTinybars: remaining * messageCap,
        seedAvailableTinybars: data.balance.balance,
        coordinatedSeedFloorTinybars: floor ?? null,
      }),
    );
    if (mode === "--testnet" && remaining > 0)
      check(
        floor &&
          /^\d+$/.test(floor) &&
          BigInt(data.balance.balance) >=
            BigInt(floor) + BigInt(remaining * messageCap),
        "Coordinated stage-four seed reserve would be reduced",
      );
  }
  if (cappedStageFour) {
    for (const rec of records)
      if (!seen.has(rec.id)) remaining += (await messagesFor(rec)).length;
    await checkSeedBudget();
  }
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
    dir = journal(home);
  await verifyTopic(topic, signer);
  for (const [index, rec] of records.entries()) {
    const messages = await messagesFor(rec);
    for (const [part, message] of messages.entries()) {
      const slot = legacyKeys
        ? String(index)
        : createHash("sha256").update(rec.id).digest("hex");
      const key = "message-" + slot + "-" + part;
      if (!legacyKeys) {
        const binding = await record(dir, "binding-" + slot + "-" + part, {
          id: rec.id,
          message,
        });
        check(
          binding.id === rec.id && binding.message === message,
          "Saved message identity differs from verified evidence",
        );
      }
      let prepared = await existing<PreparedHcs>(join(dir, key + ".json"));
      if (seen.has(rec.id) && !prepared) continue;
      if (!prepared) {
        if (cappedStageFour) await checkSeedBudget();
        prepared = await record(
          dir,
          key,
          await prepareHcs("0.0.11736783", signer, {
            type: "submit",
            topic,
            message,
            ...(cappedStageFour ? { maxFeeTinybars: messageCap } : {}),
          }),
        );
      }
      verifyPreparedSubmit(
        prepared,
        "0.0.11736783",
        topic,
        message,
        cappedStageFour ? messageCap : 20_000_000,
      );
      let receipt = await hcsReceipt(prepared.id);
      if (!receipt) {
        if (cappedStageFour) await checkSeedBudget();
        await broadcastHcs(prepared);
        for (let i = 0; i < 30 && !receipt; i++) {
          await Bun.sleep(2000);
          receipt = await hcsReceipt(prepared.id);
        }
      }
      check(receipt, "Awaiting original HCS receipt " + prepared.id);
      if (cappedStageFour) {
        check(
          receipt.charged_tx_fee <= messageCap,
          "Stage-four HCS fee limit exceeded",
        );
        if (!seen.has(rec.id)) remaining--;
      }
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
      await record(dir, "receipt-" + slot + "-" + part, line);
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
