import { test, expect } from "bun:test";
import { Interface, getAddress, id } from "ethers";
import { heirloanAbi, deployment } from "../web/generated/heirloan";
import { verifyConservation } from "./conservation-books";
const abi = new Interface(heirloanAbi),
  sponsor = getAddress("0x81529584971717651ff63780c13287a8dc49873a"),
  child = getAddress("0xfeaa70d204ed5351e9340069637a8dc22454d45a"),
  diamond = getAddress(deployment!.diamond);
const hash = "0x" + "01".repeat(32),
  application = id("Heirloan conservation v1:" + diamond + ":" + child);
function material() {
  const log = abi.encodeEventLog(abi.getEvent("DelegationChanged")!, [
    sponsor,
    child,
    application,
    0n,
    100n,
  ]);
  const parent = {
    nonce: 0,
    name: "ETHEREUMTRANSACTION",
    result: "SUCCESS",
    transaction_id: "0.0.7314364-1796452890-000000001",
    consensus_timestamp: "1796452894.606481001",
    charged_tx_fee: 30771260,
    transfers: [{ account: "0.0.11736454", amount: -30771260 }],
    token_transfers: [] as unknown[],
  };
  const result = {
    hash,
    result: "SUCCESS",
    timestamp: parent.consensus_timestamp,
    block_number: 43952111,
    from: sponsor,
    to: diamond,
    function_parameters: abi.encodeFunctionData("sponsor", [
      child,
      100n,
      application,
      1796459800,
      "0x",
    ]),
    logs: [{ address: diamond, ...log }],
  };
  return { parent, result };
}
test("a partial conservation journal books only actual project sponsor gas", () => {
  const { parent, result } = material();
  const rec = verifyConservation(hash, result, [parent], sponsor);
  expect(rec.book.body.amount).toBe(30771260);
  expect(rec.book.body.payer).toBe("0.0.11736454");
  expect(rec.book.body.kind).toBe("network");
  expect(rec.book.body.counterparty).toBe("in-house");
  expect(rec.book.applicationId).toBe(application);
});
test("a repeated log or mismatching source, amount, fee, or token movement is rejected", () => {
  const { parent, result } = material();
  for (const candidate of [
    { ...result, from: child },
    { ...result, to: child },
    { ...result, logs: [...result.logs, ...result.logs] },
    {
      ...result,
      function_parameters: abi.encodeFunctionData("sponsor", [
        child,
        200n,
        application,
        1796459800,
        "0x",
      ]),
    },
  ]) {
    expect(() =>
      verifyConservation(hash, candidate, [parent], sponsor),
    ).toThrow();
  }
  expect(() =>
    verifyConservation(
      hash,
      result,
      [{ ...parent, charged_tx_fee: 300 }],
      sponsor,
    ),
  ).toThrow();
  expect(() =>
    verifyConservation(
      hash,
      result,
      [{ ...parent, token_transfers: [{}] }],
      sponsor,
    ),
  ).toThrow();
});
