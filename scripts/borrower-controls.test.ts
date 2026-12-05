import { test, expect } from "bun:test";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  getAddress,
  type TransactionReceipt,
  zeroAddress,
} from "viem";
import {
  actionFor,
  actionCall,
  asset,
  positiveId,
  product,
  requireWallet,
  receiptOutcome,
  type Terms,
} from "../web/lib/borrower";
import { heirloanAbi } from "../web/generated/heirloan";
const borrower = getAddress("0x0000000000000000000000000000000000000001");
const t: Terms = {
  kind: "loan",
  id: 2n,
  block: 1n,
  borrower,
  sponsor: zeroAddress,
  treasury: zeroAddress,
  principal: 1000n,
  premium: 100n,
  delegation: 20n,
  protocol: 80n,
  state: "Active",
  linkedLoan: 0n,
  deadline: 1n,
  term: 0n,
  balance: 1100n,
  allowance: 0n,
};
test("a borrower can draw a funded available offer only with its quoted total premium", () => {
  const offer: Terms = { ...t, kind: "offer", state: "Available" };
  expect(
    decodeFunctionData({
      abi: heirloanAbi,
      data: actionCall(offer, "draw").data,
    }),
  ).toEqual({ functionName: "borrow", args: [2n, 100n] });
  for (const state of [
    "Drawn",
    "Expired",
    "Awaiting schedule funding",
  ] as const)
    expect(actionFor({ ...offer, state })).toBeNull();
});
test("repayment approval is exact, bound to the deployed token and spender, and requires full cash", () => {
  for (const allowance of [0n, 1n, 1099n, 1101n, 2n ** 256n - 1n]) {
    const call = actionCall({ ...t, allowance }, "approve");
    expect(call.to).toBe(asset);
    expect(decodeFunctionData({ abi: erc20Abi, data: call.data })).toEqual({
      functionName: "approve",
      args: [product, 1100n],
    });
  }
  expect(actionFor({ ...t, balance: 1099n })).toBeNull();
  expect(
    decodeFunctionData({
      abi: heirloanAbi,
      data: actionCall({ ...t, allowance: 1100n }, "repay").data,
    }),
  ).toEqual({ functionName: "repay", args: [2n] });
  for (const state of ["Past due", "Defaulted", "Repaid"] as const)
    expect(actionFor({ ...t, state })).toBeNull();
});
test("chain, selected account and positive uint256 are checked before wallet writes", () => {
  for (const chain of ["0x1", "0x127"])
    expect(() => requireWallet(chain, [borrower], borrower)).toThrow("296");
  expect(() =>
    requireWallet("0x128", [zeroAddress, borrower], borrower),
  ).toThrow("borrower");
  expect(() => requireWallet("0x128", [borrower], borrower)).not.toThrow();
  for (const id of ["01", "0", "1.5", "-1", String(2n ** 256n)])
    expect(positiveId(id)).toBe(false);
  expect(positiveId(String(2n ** 256n - 1n))).toBe(true);
});
test("the settlement receipt binds the repayment, borrower and exact premium split", () => {
  const topics = encodeEventTopics({
    abi: heirloanAbi,
    eventName: "Repaid",
    args: { loanId: 2n, borrower },
  });
  const data = encodeAbiParameters(
    [
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
    ],
    [1000n, 80n, 20n, 40n],
  );
  const receipt = {
    status: "success",
    from: borrower,
    to: product,
    logs: [{ address: product, topics, data }],
  } as unknown as TransactionReceipt;
  expect(receiptOutcome(receipt, t, "repay").loanId).toBe(2n);
  expect(() => receiptOutcome(receipt, { ...t, id: 3n }, "repay")).toThrow();
  expect(() =>
    receiptOutcome({ ...receipt, status: "reverted" }, t, "repay"),
  ).toThrow();
  expect(() => receiptOutcome({ ...receipt, to: asset }, t, "repay")).toThrow();
  expect(() =>
    receiptOutcome(receipt, { ...t, delegation: 21n }, "repay"),
  ).toThrow();
});

test("credit register rows preserve the active loan ID returned by the deployed account ABI", async () => {
  const { readTree } = await import("../web/lib/tree");
  const { encodeFunctionResult } = await import("viem");
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.includes("mirrornode"))
      return Response.json({ blocks: [{ number: 55 }] });
    const q = JSON.parse(String(init?.body));
    if (q.method !== "eth_call")
      throw Error("Unexpected test RPC method " + q.method);
    const f = decodeFunctionData({ abi: heirloanAbi, data: q.params[0].data });
    const block = q.params[1];
    expect(block).toBe("0x37");
    let result;
    switch (f.functionName) {
      case "account":
        result = encodeFunctionResult({
          abi: heirloanAbi,
          functionName: "account",
          result: {
            parent: zeroAddress,
            depth: 0,
            incoming: 0n,
            outgoing: 0n,
            base: 1000n,
            earned: 0n,
            debt: 10n,
            limit: 1000n,
            activeLoan: 2n,
          },
        });
        break;
      case "totals":
        result = encodeFunctionResult({
          abi: heirloanAbi,
          functionName: "totals",
          result: [1000n, 0n, 10n, 0n, 0n],
        });
        break;
      case "seeds":
        result = encodeFunctionResult({
          abi: heirloanAbi,
          functionName: "seeds",
          result: [[borrower], 1n],
        });
        break;
      case "children":
        result = encodeFunctionResult({
          abi: heirloanAbi,
          functionName: "children",
          result: [[], 0n],
        });
        break;
      default:
        throw Error("Unexpected read " + f.functionName);
    }
    return Response.json({ id: q.id, jsonrpc: "2.0", result });
  }) as typeof fetch;
  try {
    const snapshot = await readTree();
    expect(snapshot.rows[0]?.activeLoan).toBe(2n);
  } finally {
    globalThis.fetch = original;
  }
});
