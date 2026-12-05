import {
  decodeEventLog,
  getAddress,
  toEventSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { heirloanAbi } from "../../../web/generated/heirloan";
import type { Sql } from "../intake/store";
import { seedName } from "../identity/service";

export const seedAddress = getAddress(
  "0x27948195325941D2Cb528c075338335EdF02c79C",
);
const fixture = getAddress("0x81529584971717651fF63780c13287a8dC49873a");
const mirror = "https://testnet.mirrornode.hedera.com";
export type Edge = {
  account: Address;
  parent: Address;
  name: string | null;
  label: string | null;
  source: string;
  generation: number;
  status: string;
  detail: string;
  next: number;
  ensBlock: string | null;
  hederaBlock: string | null;
};
export type NameProof = {
  name: string;
  account: Address;
  expiresAt: string;
  signature: Hex;
};
export type Log = {
  address: string;
  timestamp: string;
  index: number;
  topics: Hex[];
  data: Hex;
};
type Page = { logs: Log[]; links: { next: string | null } };
type Cursor = { end: string; page: string | null; done: number };
export type Signed = {
  name: string;
  expiresAt: string;
  attempted: boolean;
  account: Address;
  hash: Hex;
  raw: Hex;
  purpose: string;
  to: Address;
};

export class NameStore {
  constructor(
    private sql: Sql,
    private atomic: <T>(f: () => T) => T,
  ) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS cursor(id INTEGER PRIMARY KEY CHECK(id=1),end TEXT NOT NULL,page TEXT,done INTEGER NOT NULL)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS sources(source TEXT PRIMARY KEY)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS edges(account TEXT PRIMARY KEY,parent TEXT NOT NULL,name TEXT,label TEXT,source TEXT NOT NULL,generation INTEGER NOT NULL,status TEXT NOT NULL,detail TEXT NOT NULL,next INTEGER NOT NULL,ensBlock TEXT,hederaBlock TEXT,lastTx TEXT)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS proofs(account TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS signed(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS submissions(hash TEXT PRIMARY KEY,account TEXT NOT NULL,purpose TEXT NOT NULL,block TEXT NOT NULL,success INTEGER NOT NULL)",
    );
  }
  cursor() {
    return [
      ...this.sql.exec("SELECT end,page,done FROM cursor WHERE id=1"),
    ][0] as Cursor | undefined;
  }
  edge(account: Address) {
    return [
      ...this.sql.exec("SELECT * FROM edges WHERE account=?", account),
    ][0] as Edge | undefined;
  }
  next(now = Date.now()) {
    return [
      ...this.sql.exec(
        "SELECT * FROM edges WHERE next<=? ORDER BY next, account LIMIT 1",
        now,
      ),
    ][0] as Edge | undefined;
  }
  status(after: string | null = null) {
    const rows = [
      ...this.sql.exec(
        "SELECT account,parent,name,source,generation,status,detail,ensBlock,hederaBlock,lastTx FROM edges WHERE (? IS NULL OR source<?) ORDER BY source DESC LIMIT 51",
        after,
        after,
      ),
    ];
    return {
      cursor: this.cursor()?.end ?? null,
      complete: !!this.cursor()?.done,
      edges: rows.slice(0, 50),
      next: rows.length > 50 ? String(rows[49]!.source) : null,
    };
  }
  desired(edge: Edge) {
    const parent =
      edge.parent === seedAddress ? seedName : this.edge(edge.parent)?.name;
    if (!parent) return null;
    const label =
      edge.parent === seedAddress && edge.account === fixture
        ? "applicant"
        : edge.label;
    return label ? label + "." + parent : null;
  }
  bindLabel(account: Address, nativeId: string) {
    if (!/^0\.0\.[1-9]\d{0,17}$/.test(nativeId))
      throw Error("Invalid Hedera entity");
    const label = "agent-" + nativeId.slice(4);
    const prior = this.edge(account);
    if (!prior || (prior.label && prior.label !== label))
      throw Error("Hedera entity changed");
    this.sql.exec(
      "UPDATE edges SET label=? WHERE account=? AND label IS NULL",
      label,
      account,
    );
  }
  progress(
    edge: Edge,
    name: string | null,
    status: string,
    detail: string,
    delay: number,
    blocks: { ens?: string; hedera?: string } = {},
  ) {
    this.sql.exec(
      "UPDATE edges SET name=?,status=?,detail=?,next=?,ensBlock=COALESCE(?,ensBlock),hederaBlock=COALESCE(?,hederaBlock) WHERE account=? AND generation=?",
      name,
      status,
      detail,
      Date.now() + delay,
      blocks.ens ?? null,
      blocks.hedera ?? null,
      edge.account,
      edge.generation,
    );
  }
  proof(account: Address) {
    const row = [
      ...this.sql.exec("SELECT body FROM proofs WHERE account=?", account),
    ][0];
    return row ? (JSON.parse(String(row.body)) as NameProof) : null;
  }
  saveProof(p: NameProof) {
    this.atomic(() => {
      const previous = this.proof(p.account);
      if (previous && BigInt(previous.expiresAt) >= BigInt(p.expiresAt)) return;
      this.sql.exec(
        "INSERT OR REPLACE INTO proofs VALUES(?,?)",
        p.account,
        JSON.stringify(p),
      );
      this.sql.exec(
        "UPDATE edges SET next=0,generation=generation+1,status='pending',detail=? WHERE account=?",
        "Consent accepted. Waiting for verified ENS records.",
        p.account,
      );
    });
  }
  pending() {
    const row = [...this.sql.exec("SELECT body FROM signed WHERE id=1")][0];
    return row ? (JSON.parse(String(row.body)) as Signed) : null;
  }
  stage(p: Signed) {
    const descriptions: Record<string, string> = {
      "deploy-child-registry": "Deploying the child registry",
      "register-child": "Registering the nested name",
      "publish-records": "Publishing ENS records",
    };
    this.atomic(() => {
      this.sql.exec("INSERT INTO signed VALUES(1,?)", JSON.stringify(p));
      this.sql.exec(
        "UPDATE edges SET status='pending',detail=? WHERE account=?",
        (descriptions[p.purpose] ?? "Updating the nested name") +
          ". Awaiting Sepolia confirmation.",
        p.account,
      );
    });
  }
  beforeRelay(p: Signed) {
    if (!p.attempted)
      this.sql.exec(
        "UPDATE signed SET body=? WHERE id=1 AND body=?",
        JSON.stringify({ ...p, attempted: true }),
        JSON.stringify(p),
      );
  }
  invalidated(p: Signed) {
    this.atomic(() => {
      if (!p.attempted)
        this.sql.exec(
          "DELETE FROM signed WHERE id=1 AND body=?",
          JSON.stringify(p),
        );
      this.sql.exec(
        "UPDATE edges SET status='pending',detail=?,next=? WHERE account=?",
        p.attempted
          ? "Authorization changed after relay; checking the submitted receipt"
          : "Authorization changed before relay; rechecking the active edge",
        Date.now() + 30000,
        p.account,
      );
    });
  }
  receipt(p: Signed, block: bigint, ok: boolean) {
    this.atomic(() => {
      this.sql.exec(
        "INSERT OR IGNORE INTO submissions VALUES(?,?,?,?,?)",
        p.hash,
        p.account,
        p.purpose,
        block.toString(),
        ok ? 1 : 0,
      );
      this.sql.exec(
        "UPDATE edges SET lastTx=?,next=?,status=?,detail=? WHERE account=?",
        p.hash,
        ok ? 0 : Date.now() + 300000,
        ok ? "pending" : "failed",
        ok ? "Confirming resolver state" : "Sepolia transaction reverted",
        p.account,
      );
      this.sql.exec(
        "DELETE FROM signed WHERE id=1 AND body=?",
        JSON.stringify(p),
      );
    });
  }
  async scan(
    diamond: Address,
    end: string,
    load: (url: string) => Promise<Page>,
  ) {
    if (!/^\d{10}\.\d{9}$/.test(end))
      throw Error("Invalid confirmed Mirror watermark");
    const cursor = this.cursor(),
      target = cursor && !cursor.done ? cursor.end : end;
    if (cursor?.done && cursor.end >= end) return;
    const path = "/api/v1/contracts/" + diamond + "/results/logs",
      q = new URLSearchParams({
        order: "asc",
        limit: "100",
        timestamp: "lte:" + target,
      });
    if (cursor?.done) q.append("timestamp", "gt:" + cursor.end);
    const url = new URL(cursor?.page ?? path + "?" + q, mirror);
    if (
      url.origin !== mirror ||
      url.pathname.toLowerCase() !== path.toLowerCase()
    )
      throw Error("Untrusted pagination URL");
    const page = await load(url.href);
    if (page.links.next) {
      const next = new URL(page.links.next, mirror);
      if (
        next.origin !== mirror ||
        next.pathname.toLowerCase() !== path.toLowerCase() ||
        next.href === url.href
      )
        throw Error("Invalid Mirror continuation");
    }
    this.atomic(() => {
      if (JSON.stringify(cursor) !== JSON.stringify(this.cursor())) return;
      for (const log of page.logs) {
        if (
          log.address.toLowerCase() !== diamond.toLowerCase() ||
          !/^\d{10}\.\d{9}$/.test(log.timestamp) ||
          log.timestamp > target ||
          !Number.isSafeInteger(log.index) ||
          log.index < 0
        )
          throw Error("Invalid product log");
        if (
          !log.topics[0] ||
          ![
            toEventSelector(
              "DelegationChanged(address,address,bytes32,uint256,uint256)",
            ),
            toEventSelector(
              "LossApplied(uint256,address,address,uint256,uint256,uint256)",
            ),
          ].includes(log.topics[0])
        )
          continue;
        const e = decodeEventLog({
          abi: heirloanAbi,
          data: log.data,
          topics: log.topics as [Hex, ...Hex[]],
        });
        let parent: Address, account: Address;
        if (e.eventName === "DelegationChanged") {
          parent = e.args.parent;
          account = e.args.child;
        } else if (
          e.eventName === "LossApplied" &&
          e.args.child !== zeroAddress &&
          e.args.edgeReduction > 0n
        ) {
          parent = e.args.node;
          account = e.args.child;
        } else continue;
        const source = log.timestamp + "-" + String(log.index).padStart(8, "0");
        if (
          ![
            ...this.sql.exec(
              "INSERT OR IGNORE INTO sources VALUES(?) RETURNING source",
              source,
            ),
          ].length
        )
          continue;
        const old = this.edge(account);
        if (old && old.parent !== parent)
          throw Error("Immutable sponsor binding changed");
        this.sql.exec(
          "INSERT INTO edges(account,parent,source,generation,status,detail,next) VALUES(?,?,?,1,'pending','New Hedera delegation',0) ON CONFLICT(account) DO UPDATE SET source=excluded.source,generation=generation+1,status='pending',detail=excluded.detail,next=0",
          account,
          parent,
          source,
        );
      }
      this.sql.exec(
        "INSERT OR REPLACE INTO cursor VALUES(1,?,?,?)",
        target,
        page.links.next,
        page.links.next ? 0 : 1,
      );
    });
  }
}
