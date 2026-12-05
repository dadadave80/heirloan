import { expect, test } from "bun:test";
import { encodeAbiParameters, encodeEventTopics, pad, toHex } from "viem";
import { dayRange, loanHistory } from "../web/lib/loan-history";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
const borrower = "0x81529584971717651fF63780c13287a8dC49873a";
test("published repayment maps principal, premium and newly earned credit to its native settlement", async () => {
  const topics = encodeEventTopics({
    abi: heirloanAbi,
    eventName: "Repaid",
    args: { loanId: 1n, borrower },
  });
  const log = {
    topics,
    address: deployment!.diamond,
    timestamp: "1796431524.412570747",
    index: 3,
    data: encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [10000n, 800n, 200n, 400n],
    ),
  };
  const page = (logs: unknown[], next: string | null = null) =>
    Response.json({ logs, links: { next } });
  const rows = await loanHistory(borrower, "2026-12-05", async (url) => {
    expect(new URL(String(url)).searchParams.get("topic2")).toBe(
      pad(borrower).toLowerCase(),
    );
    return page([
      log,
      { ...log, topics: [toHex(123n, { size: 32 }), topics[1], topics[2]] },
    ]);
  });
  expect(rows).toEqual([
    {
      title: "Loan 1 repaid",
      detail: "0.011 test USDC returned · 0.0004 test USDC credit earned",
      time: log.timestamp,
      terms: "/borrow/loan/1",
      index: 3,
    },
  ]);
  await expect(
    loanHistory(borrower, "2026-12-05", async () =>
      page([log], "https://example.org"),
    ),
  ).rejects.toThrow("Invalid Mirror");
  expect(() => dayRange("2026-02-31")).toThrow("Invalid UTC day");
});
