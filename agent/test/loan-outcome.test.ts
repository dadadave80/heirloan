import { expect, test } from "bun:test";
import { encodeEventTopics, encodeAbiParameters } from "viem";
import { deployment, heirloanAbi } from "../../web/generated/heirloan";
import { outcomeRecord } from "../src/intake/outcome";

const account = "0x81529584971717651fF63780c13287a8dC49873a",
  id = "0x1234";
const topics = encodeEventTopics({
  abi: heirloanAbi,
  eventName: "Repaid",
  args: { loanId: 1n, borrower: account },
});
const log = {
  address: deployment!.diamond,
  timestamp: "1796431524.412570747",
  topics,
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
const loan = {
  borrower: account,
  principal: 10000n,
  protocolPremium: 800n,
  delegationPremium: 200n,
  due: 1796438725n,
} as const;
test("a repayment binds the observation to the exact deployed contract, borrower and loan", () => {
  const record = outcomeRecord(id, "repaid", 1n, 1n, loan, log);
  expect(record.body.earnedCreditBaseUnits).toBe("400");
  expect(record.body.settlementReceipt).toBe(log.timestamp);
  expect(record.applicationId).toBe(id);
  expect(() => outcomeRecord(id, "repaid", 2n, 1n, loan, log)).toThrow();
  expect(() => outcomeRecord(id, "defaulted", 1n, 1n, loan, log)).toThrow();
  expect(() =>
    outcomeRecord(id, "repaid", 1n, 1n, { ...loan, principal: 11000n }, log),
  ).toThrow();
});
test("default and draw receipts require the right loan, offer and recorded transfer", () => {
  const defaults = encodeEventTopics({
    abi: heirloanAbi,
    eventName: "Defaulted",
    args: { loanId: 1n, borrower: account },
  });
  const loss = {
    ...log,
    topics: defaults,
    data: encodeAbiParameters([{ type: "uint256" }], [10000n]),
  };
  expect(outcomeRecord(id, "defaulted", 1n, 1n, loan, loss).body.state).toBe(
    "defaulted",
  );
  const draw = {
    ...log,
    topics: encodeEventTopics({
      abi: heirloanAbi,
      eventName: "Borrowed",
      args: { loanId: 1n, borrower: account, offerId: 2n },
    }),
    data: encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [10000n, loan.due, 800n, 200n],
    ),
  };
  expect(outcomeRecord(id, "active", 1n, 2n, loan, draw).body.state).toBe(
    "active",
  );
  expect(() => outcomeRecord(id, "active", 1n, 3n, loan, draw)).toThrow();
});
