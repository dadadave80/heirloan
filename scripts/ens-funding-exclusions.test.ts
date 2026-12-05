import { test, expect } from "bun:test";
import {
  confirmedActivationRows,
  nativeRowFingerprint,
} from "./ens-funding-exclusions";
const row = {
  transaction_id: "0.0.1-1796460000-100000000",
  transaction_hash: "native-hash",
  consensus_timestamp: "1796461000.000000000",
  nonce: 0,
  name: "ETHEREUMTRANSACTION",
  entity_id: "0.0.11742912",
  result: "SUCCESS",
  scheduled: false,
  charged_tx_fee: 114884406,
  transfers: [{ account: "0.0.10499114", amount: -114884407 }],
  token_transfers: [],
};
const proof = {
  hash: "0x" + "ab".repeat(32),
  rows: [row],
  nonce: 411,
  debitWei: 1148844070000000000n,
  block: 43956388,
};
test("only the exact verified native row is excluded at or before the funding watermark", () => {
  const set = confirmedActivationRows([proof], 43956388);
  expect(set.has(nativeRowFingerprint(row))).toBe(true);
  for (const changed of [
    { ...row, charged_tx_fee: 1 },
    { ...row, transfers: [] },
    { ...row, token_transfers: [{}] },
    { ...row, transaction_hash: "other" },
    { ...row, scheduled: true },
    { ...row, consensus_timestamp: "1796461000.000000001" },
  ])
    expect(set.has(nativeRowFingerprint(changed))).toBe(false);
  expect(confirmedActivationRows([proof], 43956387).size).toBe(0);
});
test("conflicting or over-budget evidence creates no exclusions", () => {
  for (const other of [
    { ...proof },
    { ...proof, nonce: 412, block: 43956389, hash: "other" },
    { ...proof, debitWei: 1654632550000000001n },
    { ...proof, nonce: 410 },
    { ...proof, block: 43956000 },
  ])
    expect(confirmedActivationRows([proof, other], 43957000).size).toBe(0);
});
