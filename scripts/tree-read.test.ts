import { expect, test } from "bun:test";
import { zeroAddress } from "viem";
import { allAccounts, usdc } from "../web/lib/tree";

test("handles exact register page boundaries and preserves test USDC precision", async () => {
  const cursors: bigint[] = [];
  const result = await allAccounts(async cursor => {
    cursors.push(cursor);
    return cursor === 0n ? [Array(64).fill(zeroAddress), 64n] : [[], 64n];
  });
  expect(result).toHaveLength(64);
  expect(cursors).toEqual([0n, 64n]);
  expect(usdc(1n)).toBe("0.000001");
  await expect(allAccounts(async () => [[zeroAddress], 0n])).rejects.toThrow("inconsistent page");
});
