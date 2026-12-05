import { expect, test } from "bun:test";
import { Wallet } from "ethers";
import { unitsNeeded, verifyDepositIntent } from "./fund-isolated-deposit";
test("deposit requires only the positive balance shortfall, capped at 50,000 base units", () => {
  expect(unitsNeeded(9000n)).toBe(41000n);
  expect(unitsNeeded(0n)).toBe(50000n);
  expect(unitsNeeded(50001n)).toBe(0n);
  expect(() => unitsNeeded(-1n)).toThrow();
});
test("refuses a different signer or amount on recovered intent", async () => {
  const w = Wallet.createRandom();
  const raw = await w.signTransaction({
    type: 0,
    chainId: 296,
    nonce: 0,
    gasLimit: 21000,
    gasPrice: 1,
    to: w.address,
  });
  expect(() =>
    verifyDepositIntent({
      raw,
      hash: "0x",
      units: "50001",
      startingBalance: "0",
      nonce: 0,
      feeBound: "21000",
    }),
  ).toThrow();
  expect(() =>
    verifyDepositIntent({
      raw,
      hash: "0x",
      units: "41000",
      startingBalance: "9000",
      nonce: 0,
      feeBound: "21000",
    }),
  ).toThrow();
});

import { Interface, Transaction } from "ethers";
import {
  validateGrantTerms,
  verifyNativeSender,
  actualNativeFee,
  prerequisiteIdentity,
} from "./fund-isolated-deposit";
const adminAlias = "0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd",
  adminId = "0.0.10499114";
test("accepts both native representations of the confirmed signer, with a separately bound account ID", () => {
  verifyNativeSender("0x0000000000000000000000000000000000a0342a", adminId);
  verifyNativeSender(adminAlias, adminId);
  expect(() =>
    verifyNativeSender("0x0000000000000000000000000000000000a0342b", adminId),
  ).toThrow();
  expect(() => verifyNativeSender(adminAlias, "0.0.10499115")).toThrow();
});
test("historical HTS transfer charges match hbar1 across the full native group", () => {
  const fee = 7002640,
    rows = [
      {
        charged_tx_fee: fee,
        transfers: [
          { account: "0.0.802", amount: fee },
          { account: adminId, amount: -fee },
        ],
      },
      { charged_tx_fee: 0, transfers: [] },
    ],
    bound = BigInt(fee) * 10n ** 10n;
  expect(actualNativeFee(rows, bound)).toEqual(7002640n);
  expect(() => actualNativeFee(rows, bound - 1n)).toThrow();
  expect(() =>
    actualNativeFee(
      [
        ...rows,
        { charged_tx_fee: 1, transfers: [{ account: adminId, amount: -1 }] },
      ],
      bound,
    ),
  ).toThrow();
  expect(() =>
    actualNativeFee(
      [
        ...rows,
        { charged_tx_fee: 0, transfers: [{ account: adminId, amount: -1 }] },
      ],
      bound,
    ),
  ).toThrow();
  expect(() =>
    actualNativeFee(
      [
        {
          charged_tx_fee: fee,
          transfers: [{ account: "0.0.8", amount: -fee }],
        },
      ],
      bound,
    ),
  ).toThrow();
});
test("validates the public default identity before fetching its native terminal receipt", () => {
  const report = {
    fixture: "public-depth-eight",
    target: "0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19",
    loanId: "3",
    drawHash: "0x" + "01".repeat(32),
  };
  expect(prerequisiteIdentity(report).loanId).toBe(3n);
  for (const changed of [
    {},
    { ...report, fixture: "isolated-breaker" },
    { ...report, target: adminAlias },
    { ...report, drawHash: "0x" },
  ])
    expect(() => prerequisiteIdentity(changed)).toThrow();
});
test("rejects changed calldata, nonce, fee and amount separately from signature recovery", () => {
  const token = "0x0000000000000000000000000000000000068cda",
    seed = "0x27948195325941D2Cb528c075338335EdF02c79C",
    iface = new Interface(["function transfer(address,uint256)"]);
  const t = {
    type: 0,
    chainId: 296n,
    to: token,
    nonce: 1,
    gasPrice: 2n,
    gasLimit: 21000n,
    value: 0n,
    data: iface.encodeFunctionData("transfer", [seed, 41000n]),
  };
  const intent = {
    raw: "",
    hash: "",
    units: "41000",
    startingBalance: "9000",
    nonce: 1,
    feeBound: "42000",
  };
  validateGrantTerms(Transaction.from(t), intent);
  for (const changed of [
    { ...t, nonce: 2 },
    { ...t, gasPrice: 3n },
    { ...t, data: iface.encodeFunctionData("transfer", [seed, 41001n]) },
    { ...t, data: iface.encodeFunctionData("transfer", [adminAlias, 41000n]) },
  ])
    expect(() =>
      validateGrantTerms(Transaction.from(changed), intent),
    ).toThrow();
});
import { relayUnseenGrant } from "./fund-isolated-deposit";
test("a retained unsent grant rechecks the live prerequisite and current funding before relay", async () => {
  for (const stale of ["prerequisite", "funding", "none"]) {
    const visited: string[] = [];
    const step = async (k: string) => {
      visited.push(k);
      if (k === stale) throw Error(k);
    };
    const relay = relayUnseenGrant(
      () => step("prerequisite"),
      () => step("funding"),
      () => step("relay"),
    );
    if (stale === "none") await relay;
    else await expect(relay).rejects.toThrow(stale);
    expect(visited).toEqual(
      stale === "prerequisite"
        ? ["prerequisite"]
        : stale === "funding"
          ? ["prerequisite", "funding"]
          : ["prerequisite", "funding", "relay"],
    );
  }
});
