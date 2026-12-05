import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { toEventSelector, pad, type Hex } from "viem";
import { loanHistory } from "../src/intake/history";
import type { Sql } from "../src/intake/store";

test("Mirror pagination resumes across calls, preserves snapshot bounds and indexes each log once", async () => {
  const db = new Database(":memory:");
  const sql: Sql = {
    exec: (q, ...a) => db.query(q).all(...a) as Record<string, unknown>[],
  };
  const contract = "0x0000000000000000000000000000000000000001";
  const user = "0x0000000000000000000000000000000000000002";
  const path = "/api/v1/contracts/" + contract + "/results/logs";
  const timestamp = "1800000100.000000000";
  const seen: string[] = [];
  const load = async (url: string) => {
    const u = new URL(url);
    seen.push(u.search);
    const page = Number(u.searchParams.get("cursor") ?? "0");
    return {
      logs: [
        {
          address: contract,
          topics: [
            toEventSelector(
              "Repaid(uint256,address,uint256,uint256,uint256,uint256)",
            ),
            pad("0x01"),
            pad(user),
          ],
          timestamp: "1800000000.000000000",
          data: "0x" as Hex,
          index: page,
        },
      ],
      links: { next: page < 6 ? path + "?cursor=" + (page + 1) : null },
    };
  };
  await expect(
    loanHistory(sql, contract, timestamp, user, user, load),
  ).rejects.toThrow("synchronization pending");
  expect(
    (await loanHistory(sql, contract, timestamp, user, user, load)).repaid,
  ).toBe(7);
  expect(
    await loanHistory(sql, contract, "1799999999.000000000", user, user, load),
  ).toEqual({ repaid: 0, defaulted: 0, gross: 0n });
  expect(seen).toHaveLength(7);
});
