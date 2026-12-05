import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { deployment, heirloanAbi } from "../../web/generated/heirloan";
import { NameStore, seedAddress, type Log } from "../src/name-sync/store";

const contract = deployment!.diamond,
  child = getAddress("0x81529584971717651fF63780c13287a8dC49873a"),
  other = getAddress("0x0123456789123456789012345678901234567890"),
  id = toHex(8, { size: 32 }),
  end = "1796439489.000000009",
  path = "/api/v1/contracts/" + contract + "/results/logs";
function store(db: Database) {
  return new NameStore(
    { exec: (q, ...v) => db.query(q).all(...v) as Record<string, unknown>[] },
    (fn) => db.transaction(fn)(),
  );
}
function delegation(parent: Address, user: Address, index = 0): Log {
  return {
    address: contract,
    timestamp: end,
    index,
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [0n, 5000n],
    ),
    topics: encodeEventTopics({
      abi: heirloanAbi,
      eventName: "DelegationChanged",
      args: { parent, child: user, applicationId: id },
    }) as Hex[],
  };
}
test("resumes an interrupted Mirror page, deduplicates order/index, and retains nested lineage after restart", async () => {
  const db = new Database(":memory:");
  let s = store(db);
  const p = delegation(seedAddress, child);
  await s.scan(contract, end, async () => ({
    logs: [p],
    links: { next: path + "?page=2" },
  }));
  let edge = s.edge(child)!;
  expect(s.desired(edge)).toBe("applicant.seed.heirloan.eth");
  s.progress(edge, s.desired(edge), "succeeded", "verified", 80000, {
    ens: "1",
    hedera: "2",
  });
  s = store(db);
  expect(s.cursor()?.done).toBe(0);
  await s.scan(contract, end, async (url) => {
    expect(url.endsWith("?page=2")).toBe(true);
    return { logs: [p, delegation(child, other, 1)], links: { next: null } };
  });
  expect(s.edge(child)?.generation).toBe(1);
  s.bindLabel(other, "0.0.11789000");
  expect(s.desired(s.edge(other)!)).toBe(
    "agent-11789000.applicant.seed.heirloan.eth",
  );
  expect(s.cursor()?.done).toBe(1);
  await s.scan(contract, end, async () => {
    throw Error("Unnecessary read");
  });
  db.close();
});
test("positive local loss indexes the affected child and foreign logs roll back page and cursor", async () => {
  const db = new Database(":memory:"),
    s = store(db);
  const p = delegation(seedAddress, child);
  const loss = {
    ...p,
    index: 1,
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
      [8n, 0n, 0n],
    ),
    topics: encodeEventTopics({
      abi: heirloanAbi,
      eventName: "LossApplied",
      args: { loanId: 1n, node: seedAddress, child },
    }) as Hex[],
  };
  await expect(
    s.scan(contract, end, async () => ({
      logs: [p, { ...loss, address: other }],
      links: { next: null },
    })),
  ).rejects.toThrow("product log");
  expect(s.edge(child)).toBeUndefined();
  await s.scan(contract, end, async () => ({
    logs: [p, loss],
    links: { next: null },
  }));
  expect(s.edge(child)?.generation).toBe(2);
  db.close();
});
test("signed Sepolia operation stays durable across restart and public state omits signed bytes", async () => {
  const db = new Database(":memory:");
  let s = store(db);
  await s.scan(contract, end, async () => ({
    logs: [delegation(seedAddress, child)],
    links: { next: null },
  }));
  const p = {
    name: "applicant.seed.heirloan.eth",
    expiresAt: "1800000500",
    attempted: false,
    account: child,
    to: other,
    raw: "0x1234",
    hash: id,
    purpose: "publish-records",
  } as const;
  s.stage(p);
  s = store(db);
  expect(s.pending()).toEqual(p);
  expect(s.edge(child)?.detail).toBe("Publishing ENS records. Awaiting Sepolia confirmation.");
  expect(s.status().edges[0]?.detail).toBe(s.edge(child)?.detail);
  expect(JSON.stringify(s.status())).not.toContain("0x1234");
  expect(() => s.stage(p)).toThrow();
  s.receipt(p, 100n, true);
  expect(s.pending()).toBeNull();
  expect(s.status().edges[0]?.lastTx).toBe(id);
  db.close();
});

test("public pagination retains the final sponsored account beyond the first fifty", async () => {
  const db = new Database(":memory:"),
    s = store(db);
  const logs = Array.from({ length: 51 }, (_, i) =>
    delegation(seedAddress, getAddress(toHex(i + 1, { size: 20 })), i),
  );
  await s.scan(contract, end, async () => ({ logs, links: { next: null } }));
  const a = s.status(),
    b = s.status(a.next);
  expect(a.edges).toHaveLength(50);
  expect(b.edges).toHaveLength(1);
  expect(b.next).toBeNull();
  expect(b.edges[0]!.account).toBe(getAddress(toHex(1, { size: 20 })));
  db.close();
});

import { privateKeyToAccount } from "viem/accounts";
import { consentData } from "../src/identity/records";
import { acceptNestedProof } from "../src/name-sync/worker";
test("only a valid signature for the assigned full name can authorize records", async () => {
  const db = new Database(":memory:"),
    s = store(db);
  const signer = privateKeyToAccount(toHex(76543, { size: 32 })),
    name = "agent-777.seed.heirloan.eth",
    expiry = 1800000500n;
  await s.scan(contract, end, async () => ({
    logs: [delegation(seedAddress, signer.address)],
    links: { next: null },
  }));
  s.bindLabel(signer.address, "0.0.777");
  const read = async () => ({
    now: 1800000000n,
    hasCode: async () => false,
    validContractSignature: async () => false,
  });
  const signed = async (n: string) => ({
    name,
    account: signer.address,
    expiresAt: expiry.toString(),
    signature: await signer.signTypedData(
      consentData(n, signer.address, expiry),
    ),
  });
  await expect(
    acceptNestedProof(s, await signed("other.eth"), read),
  ).rejects.toThrow("Invalid operating account consent");
  const p = await signed(name);
  await expect(
    acceptNestedProof(s, { ...p, signature: "0x" }, read),
  ).rejects.toThrow();
  expect(
    await acceptNestedProof(s, { ...p, name: "other.seed.heirloan.eth" }, read),
  ).toBe(false);
  expect(s.proof(signer.address)).toBeNull();
  expect(await acceptNestedProof(s, p, read)).toBe(true);
  const edge = s.edge(signer.address)!;
  s.progress(edge, name, "succeeded", "Verified", 5000);
  expect(await acceptNestedProof(s, p, read)).toBe(true);
  expect(s.edge(signer.address)?.status).toBe("succeeded");
  const renewed = expiry + 60n;
  expect(await acceptNestedProof(s, {
    ...p,
    expiresAt: renewed.toString(),
    signature: await signer.signTypedData(consentData(name, signer.address, renewed)),
  }, read)).toBe(true);
  expect(s.edge(signer.address)?.status).toBe("pending");
  s.progress(edge, name, "succeeded", "Stale readback", 5000);
  expect(s.edge(signer.address)?.status).toBe("pending");
  expect(s.proof(signer.address)?.expiresAt).toBe(renewed.toString());
  expect(JSON.stringify(s.status())).not.toContain(p.signature);
  db.close();
});
test("invalidated unsent bytes can be discarded but a relay attempt holds its nonce until a receipt", () => {
  const db = new Database(":memory:"),
    s = store(db);
  const p = {
    account: child,
    name: "applicant.seed.heirloan.eth",
    to: other,
    raw: "0x1234",
    hash: id,
    purpose: "register-child",
    expiresAt: "1800000500",
    attempted: false,
  } as const;
  s.stage(p);
  s.invalidated(p);
  expect(s.pending()).toBeNull();
  s.stage(p);
  s.beforeRelay(p);
  const attempted = s.pending()!;
  expect(attempted.attempted).toBe(true);
  s.invalidated(attempted);
  expect(s.pending()).toEqual(attempted);
  db.close();
});

test("first public status read starts one initial scan before a cron is registered", async () => {
  const db = new Database(":memory:"),
    alarms: number[] = [];
  const ctx = {
    storage: {
      sql: {
        exec: (q: string, ...v: (string | number | null)[]) =>
          db.query(q).all(...v),
      },
      transactionSync: <T>(f: () => T) => db.transaction(f)(),
      getAlarm: async () => alarms.at(-1) ?? null,
      setAlarm: async (t: number) => {
        alarms.push(t);
      },
    },
  };
  const { NameSync } = await import("../src/name-sync/worker");
  const worker = new NameSync(ctx as never, { NAME_SYNC_MODE: "read-only" });
  const request = () =>
    worker.fetch(new Request("https://worker.test/name-sync"));
  expect((await request()).status).toBe(200);
  expect((await request()).status).toBe(200);
  expect(alarms).toHaveLength(1);
  expect(await (await request()).json()).toEqual({
    cursor: null,
    complete: false,
    edges: [],
    next: null,
  });
  db.close();
});
