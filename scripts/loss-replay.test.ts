import { expect, test } from "bun:test";
import {
  encodeEventTopics,
  encodeAbiParameters,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
import { lossPath } from "../web/lib/loss";
const borrower = "0x0000000000000000000000000000000000000011",
  sponsor = "0x0000000000000000000000000000000000000022",
  ts = "1796438725.027004208";
const event = (
  node: Address,
  child: Address,
  edge: bigint,
  earned: bigint,
  base: bigint,
  index: number,
) => ({
  address: deployment!.diamond,
  timestamp: ts,
  index,
  block_number: 100,
  topics: encodeEventTopics({
    abi: heirloanAbi,
    eventName: "LossApplied",
    args: { loanId: 3n, node, child },
  }) as [Hex, ...Hex[]],
  data: encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
    [edge, earned, base],
  ),
});
const terminal = {
  ...event(borrower, zeroAddress, 0n, 0n, 0n, 2),
  topics: encodeEventTopics({
    abi: heirloanAbi,
    eventName: "Defaulted",
    args: { loanId: 3n, borrower },
  }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: "uint256" }], [1000n]),
};
test("loss begins at the borrower and only passes the uncovered amount to its own sponsor", () => {
  const leaf = event(borrower, zeroAddress, 0n, 300n, 0n, 0),
    root = event(sponsor, borrower, 700n, 200n, 500n, 1);
  expect(lossPath(ts, [terminal, root, leaf]).path.map((n) => n.node)).toEqual([
    borrower,
    sponsor,
  ]);
  expect(() => lossPath(ts, [terminal, leaf])).toThrow();
  expect(() =>
    lossPath(ts, [
      terminal,
      leaf,
      event(sponsor, zeroAddress, 700n, 200n, 500n, 1),
    ]),
  ).toThrow();
  expect(() =>
    lossPath(ts, [
      terminal,
      leaf,
      event(sponsor, borrower, 1000n, 200n, 500n, 1),
    ]),
  ).toThrow();
});
