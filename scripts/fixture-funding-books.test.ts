import { expect, test } from "bun:test";
import { fundingLines } from "./fixture-funding-books";
import { ADMIN, ADMIN_ID } from "./fixture-budget";
import { deployment } from "../web/generated/heirloan";
import { isolatedDiamond } from "../agent/src/books";
const recipient = "0x81529584971717651fF63780c13287a8dC49873a",
  receiver = "0.0.11736454",
  scope = "conservation-" + deployment!.diamond.toLowerCase();
const native = {
  transaction_id: "0.0.7314364-1796453624-768733859",
  name: "ETHEREUMTRANSACTION",
  result: "SUCCESS",
  nonce: 0,
  scheduled: false,
  consensus_timestamp: "1796453631.364624743",
  charged_tx_fee: 3990000,
  transfers: [
    { account: ADMIN_ID, amount: -24562380 },
    { account: receiver, amount: 20572380 },
  ],
  token_transfers: [],
};
const evm = {
  hash: "0x" + "1".repeat(64),
  result: "SUCCESS",
  from: ADMIN,
  to: recipient,
  timestamp: native.consensus_timestamp,
  block_number: 1,
  amount: 20572380,
  function_parameters: "0x",
  logs: [],
};
const group = { result: evm, parent: native, group: [native] };
test("a measured direct grant and fee share their receipt and keep gross funds distinct from expense", () => {
  const lines = fundingLines(
    group,
    recipient,
    receiver,
    scope,
    20572380n,
    24562380n,
  );
  expect(
    lines.map((l) => [l.body.kind, l.body.amount, l.body.receiptLineCount]),
  ).toEqual([
    ["gasFunding", 20572380, 2],
    ["network", 3990000, 2],
  ]);
  for (const [g, account, scope_, debit] of [
    [
      { ...group, result: { ...evm, from: recipient } },
      recipient,
      scope,
      24562380n,
    ],
    [group, recipient, "isolated-" + isolatedDiamond, 24562380n],
    [group, recipient, scope, 24562381n],
    [
      { ...group, group: [{ ...native, charged_tx_fee: 3990001 }] },
      recipient,
      scope,
      24562380n,
    ],
  ] satisfies [typeof group, string, string, bigint][])
    expect(() =>
      fundingLines(g, account, receiver, scope_, 20572380n, debit),
    ).toThrow();
});
test("hollow-account activation charges each demonstrated native payer debit once", () => {
  const child = {
    ...native,
    nonce: 1,
    consensus_timestamp: "1796453631.364624744",
    name: "CRYPTOCREATEACCOUNT",
    charged_tx_fee: 50,
    transfers: [{ account: ADMIN_ID, amount: -50 }],
  };
  const lines = fundingLines(
    { ...group, group: [native, child] },
    recipient,
    receiver,
    scope,
    20572380n,
    24562430n,
  );
  expect(lines[2]?.body).toMatchObject({
    kind: "network",
    amount: 50,
    nonce: 1,
    payer: ADMIN_ID,
  });
  expect(lines[2]?.body.receiptLineCount).toBeUndefined();
  expect(() =>
    fundingLines(
      { ...group, group: [native, { ...child, transfers: [] }] },
      recipient,
      receiver,
      scope,
      20572380n,
      24562430n,
    ),
  ).toThrow();
});

test("a later scheduled execution sharing an ordinary transaction ID is verified separately", async () => {
  const { ordinaryRows } = await import("./fixture-default-books");
  const scheduled = {
    ...native,
    nonce: 1,
    name: "CONTRACTCALL",
    scheduled: true,
    consensus_timestamp: "1796460000.000000001",
  };
  expect(ordinaryRows(native, [native, scheduled])).toEqual([native]);
  expect(() => ordinaryRows(native, [native, native])).toThrow();
  expect(() => ordinaryRows(native, [native], { next: "/next" })).toThrow();
  expect(() =>
    ordinaryRows(native, [
      native,
      { ...scheduled, transaction_id: "0.0.1-1796460000-000000001" },
    ]),
  ).toThrow();
});
