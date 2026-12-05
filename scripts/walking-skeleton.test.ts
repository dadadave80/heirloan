import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet, keccak256 } from "ethers";
import {
  sendOnce,
  gasTopup,
  borrowGasShortfall,
  rpcValue,
  RESERVE,
  assertFresh,
} from "./walking-skeleton";

test("same journal never broadcasts twice after an ambiguous submission", async () => {
  const dir = await mkdtemp(join(tmpdir(), "heirloan-send-"));
  const raw = await Wallet.createRandom().signTransaction({
    chainId: 296,
    nonce: 0,
    gasLimit: 21000,
    gasPrice: 1,
    to: Wallet.createRandom().address,
  });
  let signed = 0,
    broadcast = 0;
  const sign = async () => {
    signed++;
    return raw;
  };
  try {
    await expect(
      sendOnce(dir, "deposit", sign, async () => {
        broadcast++;
        throw Error("relay unavailable");
      }),
    ).rejects.toThrow();
    const hash = await sendOnce(dir, "deposit", sign, async () => {
      broadcast++;
      return keccak256(raw);
    });
    expect(hash).toBe(keccak256(raw));
    expect({ signed, broadcast }).toEqual({ signed: 1, broadcast: 1 });
    expect(await readFile(join(dir, "deposit.json"), "utf8")).not.toContain(
      raw,
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("top-up is capped, scheduled value uses Hedera RPC units and replay needs original balances", () => {
  expect(gasTopup(10n ** 18n)).toBe(4n * 10n ** 18n);
  expect(gasTopup(8n * 10n ** 18n)).toBe(0n);
  expect(rpcValue(RESERVE)).toBe(3n * 10n ** 18n);
  expect(() =>
    assertFresh([0n, 0n, 0n, 0n, 0n], 1_000_000n, 0n, 0n, 0n),
  ).not.toThrow();
  expect(() =>
    assertFresh([990000n, 0n, 0n, 0n, 990000n], 10000n, 0n, 0n, 0n),
  ).toThrow();
});


test("funds the measured origination and repayment shortfall only, rounded to tinybars", () => {
  const need = borrowGasShortfall(2551342n, 2100000000000n, 5216510960000000000n);
  expect(need).toBeGreaterThan(0n);
  expect(need % rpcValue(1n)).toBe(0n);
  expect(borrowGasShortfall(2551342n, 2100000000000n, 5216510960000000000n + need)).toBe(0n);
  expect(() => borrowGasShortfall(6000000n, 2100000000000n, 0n)).toThrow("cap");
});
