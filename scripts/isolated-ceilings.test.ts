import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet, type JsonRpcProvider } from "ethers";
import {
  feeCeilings,
  fundingFeeCeiling,
  requireAffordable,
} from "./fixture-budget";
import { signFundingQuote } from "./fund-fixture";
import { FixtureTransactions, HBAR } from "./fixture-transactions";
test("only isolated existing-account funding uses the 0.12 HBAR ceiling", async () => {
  expect(fundingFeeCeiling(false, true)).toBe((180n * HBAR) / 100n);
  expect(fundingFeeCeiling(false, false)).toBe((22n * HBAR) / 100n);
  expect(() => fundingFeeCeiling(true, true)).toThrow();
  const cap = (12n * HBAR) / 100n;
  const actor = "0x27948195325941D2Cb528c075338335EdF02c79C";
  let invoked = 0;
  const capture = async (args: string[]) => {
    invoked++;
    expect(args.slice(0, 3)).toEqual(["cast", "mktx", actor]);
    expect(args[args.indexOf("--gas-limit") + 1]).toBe("60000");
    return "offline signing boundary";
  };
  await expect(
    signFundingQuote(
      true,
      false,
      actor,
      1n,
      60000n,
      cap / 60000n + 1n,
      7,
      capture,
    ),
  ).rejects.toThrow();
  expect(invoked).toBe(0);
  await signFundingQuote(
    true,
    false,
    actor,
    1n,
    60000n,
    cap / 60000n,
    7,
    capture,
  );
  expect(invoked).toBe(1);
});
test("isolated admission reserves 27.70 HBAR and eleven 0.12-HBAR grants", async () => {
  const rpc = {
    getBalance: async () => 8n * HBAR,
  } as unknown as JsonRpcProvider;
  const spent = 50n * HBAR - ((2770n + 132n - 800n) * HBAR) / 100n;
  await requireAffordable("isolated", rpc, "seed", "buyer", [], spent);
  await expect(
    requireAffordable("isolated", rpc, "seed", "buyer", [], spent + 1n),
  ).rejects.toThrow();
});
test("a fresh factory quote above 12.30 HBAR stops before any signer is invoked", async () => {
  const rpc = {
    estimateGas: async () => 4_938_205n,
    getFeeData: async () => ({ gasPrice: 2_000_000_000_000n }),
    getBalance: async () => 100n * HBAR,
  } as unknown as JsonRpcProvider;
  const dir = await mkdtemp(join(tmpdir(), "heirloan-deploy-ceiling-"));
  const signer = Wallet.createRandom();
  expect(feeCeilings.deploy).toBe((123n * HBAR) / 10n);
  await expect(
    new FixtureTransactions(rpc, dir, true).send(
      "deploy",
      signer,
      signer.address,
      "0x01",
      0n,
      feeCeilings.deploy,
    ),
  ).rejects.toThrow("Quoted gas exceeds the stage limit");
});
import { recheckFundingBeforeRelay } from "./fund-fixture";
test("retained funding only relays if both the live scan and settled journal leave enough budget", async () => {
  let relayed = 0;
  const relay = async () => {
    relayed++;
  };
  const limit = 50n * HBAR;
  await expect(
    recheckFundingBeforeRelay(1n, async () => limit - 1n, 1n, 1n, relay),
  ).rejects.toThrow();
  await expect(
    recheckFundingBeforeRelay(limit - 1n, async () => 1n, 1n, 1n, relay),
  ).rejects.toThrow();
  expect(relayed).toBe(0);
  await recheckFundingBeforeRelay(
    limit - 2n,
    async () => limit - 2n,
    1n,
    1n,
    relay,
  );
  expect(relayed).toBe(1);
});
