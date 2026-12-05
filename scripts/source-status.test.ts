import { expect, test } from "bun:test";
import { freshness } from "../web/lib/source-status";

test("classifies the age of the source timestamp, including the exact boundary", () => {
  expect(freshness(500, 800)).toBe("Fresh");
  expect(freshness(499, 800)).toBe("Stale");
  for (const bad of [0, NaN, Infinity, 801, 500.5]) {
    expect(() => freshness(bad, 800)).toThrow();
  }
});
