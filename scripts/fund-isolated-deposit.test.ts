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
