import {
  decodeAbiParameters,
  toEventSelector,
  type Address,
  type Hex,
} from "viem";
import { json } from "./payments";
import type { Sql } from "./store";

const mirror = "https://testnet.mirrornode.hedera.com";
const repaid = toEventSelector(
  "Repaid(uint256,address,uint256,uint256,uint256,uint256)",
);
const defaulted = toEventSelector("Defaulted(uint256,address,uint256)");
const delegation = toEventSelector(
  "DelegationChanged(address,address,bytes32,uint256,uint256)",
);
type Log = {
  address: string;
  topics: Hex[];
  data: Hex;
  timestamp: string;
  index: number;
};
type Page = { logs: Log[]; links: { next: string | null } };
type Cursor = { end: string; page: string | null; done: number };

/** Index the product's immutable Mirror logs in resumable pages. Queries remain pinned to the caller's block. */
export async function loanHistory(
  sql: Sql,
  diamond: Address,
  asOf: string,
  borrower: Address,
  sponsor: Address,
  load: (url: string) => Promise<Page> = json,
) {
  const path = "/api/v1/contracts/" + diamond + "/results/logs";
  sql.exec(
    "CREATE TABLE IF NOT EXISTS history_cursor(diamond TEXT PRIMARY KEY, end TEXT NOT NULL, page TEXT, done INTEGER NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS loan_history(diamond TEXT NOT NULL, ts TEXT NOT NULL, idx INTEGER NOT NULL, kind TEXT NOT NULL, addr TEXT NOT NULL, delta TEXT NOT NULL, PRIMARY KEY(diamond,ts,idx))",
  );
  sql.exec(
    "CREATE INDEX IF NOT EXISTS loan_history_filter ON loan_history(diamond,kind,addr,ts)",
  );
  let cursor = Array.from(
    sql.exec(
      "SELECT end,page,done FROM history_cursor WHERE diamond=?",
      diamond,
    ),
  )[0] as Cursor | undefined;
  for (let n = 0; n < 5 && (!cursor?.done || cursor.end < asOf); n++) {
    const end = cursor && !cursor.done ? cursor.end : asOf;
    const q = new URLSearchParams({
      limit: "100",
      order: "asc",
      timestamp: "lte:" + end,
    });
    if (cursor?.done) q.append("timestamp", "gt:" + cursor.end);
    const url = new URL(cursor?.page ?? path + "?" + q, mirror);
    if (
      url.origin !== mirror ||
      url.pathname.toLowerCase() !== path.toLowerCase()
    )
      throw Error("Invalid Mirror pagination");
    const page = await load(url.href);
    for (const l of page.logs) {
      if (
        !/^\d{10}\.\d{9}$/.test(l.timestamp) ||
        l.timestamp > end ||
        l.address.toLowerCase() !== diamond.toLowerCase()
      )
        throw Error("Unbound Mirror contract log");
      const kind = l.topics[0];
      if (kind !== repaid && kind !== defaulted && kind !== delegation)
        continue;
      const topic = l.topics[kind === delegation ? 1 : 2];
      if (!topic || !/^0x0{24}[0-9a-f]{40}$/i.test(topic))
        throw Error("Malformed indexed account");
      let delta = 0n;
      if (kind === delegation) {
        const [before, after] = decodeAbiParameters(
          [{ type: "uint256" }, { type: "uint256" }],
          l.data,
        );
        if (after > before) delta = after - before;
      }
      sql.exec(
        "INSERT OR IGNORE INTO loan_history VALUES(?,?,?,?,?,?)",
        diamond,
        l.timestamp,
        l.index,
        kind,
        "0x" + topic.slice(-40).toLowerCase(),
        delta.toString(),
      );
    }
    // Two applications can update the cursor concurrently. A stale response can only replay immutable rows.
    const next = { end, page: page.links.next, done: page.links.next ? 0 : 1 };
    if (cursor)
      sql.exec(
        "UPDATE history_cursor SET end=?,page=?,done=? WHERE diamond=? AND end=? AND page IS ? AND done=?",
        next.end,
        next.page,
        next.done,
        diamond,
        cursor.end,
        cursor.page,
        cursor.done,
      );
    else
      sql.exec(
        "INSERT OR IGNORE INTO history_cursor VALUES(?,?,?,?)",
        diamond,
        next.end,
        next.page,
        next.done,
      );
    cursor = Array.from(
      sql.exec(
        "SELECT end,page,done FROM history_cursor WHERE diamond=?",
        diamond,
      ),
    )[0] as Cursor;
  }
  if (!cursor?.done || cursor.end < asOf)
    throw Error("Mirror history synchronization pending");
  const count = (kind: string) =>
    Number(
      Array.from(
        sql.exec(
          "SELECT count(*) AS n FROM loan_history WHERE diamond=? AND kind=? AND addr=? AND ts<=?",
          diamond,
          kind,
          borrower.toLowerCase(),
          asOf,
        ),
      )[0]!.n,
    );
  const day = String(Math.floor(Number(asOf) / 86400) * 86400) + ".000000000";
  let gross = 0n;
  for (const v of sql.exec(
    "SELECT delta FROM loan_history WHERE diamond=? AND kind=? AND addr=? AND ts>=? AND ts<=?",
    diamond,
    delegation,
    sponsor.toLowerCase(),
    day,
    asOf,
  ))
    gross += BigInt(String(v.delta));
  return { repaid: count(repaid), defaulted: count(defaulted), gross };
}
