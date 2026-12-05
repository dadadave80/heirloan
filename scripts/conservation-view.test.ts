import { expect, test } from "bun:test";
import { getAddress, toHex, zeroAddress } from "viem";
import { conservationSnapshots } from "../web/lib/conservation";
import type { readTree } from "../web/lib/tree";
type Snapshot = Awaited<ReturnType<typeof readTree>>;
const address = (i: number) => getAddress(toHex(i, { size: 20 }));
const row = (i: number, limit: bigint) => ({
  address: address(i),
  parent: i === 1 ? zeroAddress : address(1),
  depth: i === 1 ? 0 : 1,
  base: i === 1 ? 2000n : 0n,
  incoming: i === 1 ? 0n : 100n,
  outgoing: i === 1 ? 2000n - limit : 0n,
  earned: 0n,
  debt: 0n,
  activeLoan: 0n,
  limit,
});
const steps = Array.from({ length: 20 }, (_, i) => ({
  child: address(i + 2),
  allocation: 100n,
}));
const before: Snapshot = {
  address: address(1000),
  totals: [2000n, 0n, 0n, 0n, 2000n],
  blockNumber: 1n,
  rows: [row(1, 2000n)],
};
const after: Snapshot = {
  ...before,
  blockNumber: 22n,
  rows: [row(1, 0n), ...steps.map((_, i) => row(i + 2, 100n))],
};
test("twenty distinct new children share the original sponsor capacity", () => {
  expect(conservationSnapshots(before, after, address(1), steps)).toEqual({
    start: 2000n,
    end: 0n,
    total: 2000n,
    aggregate: 2000n,
  });
  expect(() =>
    conservationSnapshots(before, after, address(1), [
      ...steps.slice(1),
      steps[1]!,
    ]),
  ).toThrow();
  expect(() =>
    conservationSnapshots(
      before,
      { ...after, rows: [row(1, 1n), ...after.rows.slice(1)] },
      address(1),
      steps,
    ),
  ).toThrow();
});
