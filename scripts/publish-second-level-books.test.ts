import { expect, test } from "bun:test";
import { stageRecords } from "./publish-second-level-books";
import type { Book } from "../agent/src/books";
test("the live second-level publication covers the full repayment, pre-window costs and actual donor", () => {
  const records = stageRecords(),
    lines = records.filter((r) => r.type === "book") as Book[];
  expect(new Set(records.map((r) => r.id)).size).toBe(19);
  expect(
    lines
      .filter((l) => l.body.timestamp === "1796451556.709506866")
      .every((l) => l.body.receiptLineCount === 4),
  ).toBe(true);
  expect(lines.find((l) => l.body.kind === "prefund")?.body.payer).toBe(
    "0.0.10499114",
  );
  expect(
    lines
      .filter((l) => l.body.kind === "network")
      .reduce((sum, l) => sum + l.body.amount, 0),
  ).toBe(988075810);
});
