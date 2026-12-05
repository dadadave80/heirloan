import { test, expect } from "bun:test";
import {
  concatHex,
  encodeAbiParameters,
  getAddress,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  consentData,
  discoverIdentity,
  hederaUsdcPreference,
  preferenceContainsUsdc,
  type IdentityReader,
} from "../src/identity/records";

const fixture = privateKeyToAccount(("0x" + "01".repeat(32)) as Hex);
const name = "fixture.eth",
  now = 1800000000n,
  expiry = now + 3600n;
const paymentAddress = getAddress("0x0000000000000000000000000000000000001234");
async function records(): Promise<IdentityReader> {
  const sig = await fixture.signTypedData(
    consentData(name, fixture.address, expiry),
  );
  const data: Record<string, Hex> = {
    "accounts[296]": encodeAbiParameters(
      [{ type: "address" }],
      [fixture.address],
    ),
    [`accounts[296][${fixture.address.toLowerCase()}]`]: encodeAbiParameters(
      [{ type: "uint256" }, { type: "bytes" }],
      [expiry, sig],
    ),
    "payment-preference": hederaUsdcPreference,
  };
  return {
    now,
    text: async (key) =>
      key === "agent-context" ? "fixture" : "https://service.example/",
    data: async (key) => data[key] || "0x",
    paymentAddress: async () => paymentAddress,
    hasCode: async () => false,
    validContractSignature: async () => false,
  };
}
test("consent binds normalized name, record chain, operating chain, account and expiry", async () => {
  const r = await records();
  expect((await discoverIdentity(name, r)).account).toBe(fixture.address);
  expect((await discoverIdentity(name, r)).paymentAddress).toBe(paymentAddress);
  await expect(discoverIdentity("other.eth", r)).rejects.toThrow("consent");
  await expect(discoverIdentity(name, { ...r, now: expiry })).rejects.toThrow(
    "validity",
  );
  await expect(
    discoverIdentity(name, { ...r, now: expiry - 731n * 86400n }),
  ).rejects.toThrow("validity");
  await expect(
    discoverIdentity(name, { ...r, hasCode: async () => true }),
  ).rejects.toThrow("consent");
});
test("missing or ambiguous records fail closed", async () => {
  const r = await records();
  for (const data of [
    async () => "0x" as Hex,
    async () => ("0x" + "00".repeat(64)) as Hex,
  ]) {
    await expect(discoverIdentity(name, { ...r, data })).rejects.toThrow();
  }
  await expect(
    discoverIdentity(name, { ...r, paymentAddress: async () => zeroAddress }),
  ).rejects.toThrow("payment address");
  await expect(
    discoverIdentity(name, { ...r, text: async () => null }),
  ).rejects.toThrow();
});
test("entire preference is parsed, including records after a matching asset", () => {
  expect(hederaUsdcPreference).toBe(
    "0x00010000020128140000000000000000000000000000000000068cda",
  );
  expect(
    preferenceContainsUsdc(
      concatHex(["0x00010000010100", hederaUsdcPreference]),
    ),
  ).toBe(true);
  expect(preferenceContainsUsdc("0x00010000010100")).toBe(false);
  expect(() =>
    preferenceContainsUsdc(concatHex([hederaUsdcPreference, "0xff"])),
  ).toThrow();
  expect(() => preferenceContainsUsdc("0x0001000002000100")).toThrow();
});

import { decodeFunctionData, hashDomain, parseAbi } from "viem";
import { setupCalls, fixtureName } from "../src/identity/setup";
import { catalogResolver } from "../src/identity/live";
test("wrong record chain and wrong account chain signatures fail independently", async () => {
  const r = await records(),
    correct = consentData(name, fixture.address, expiry);
  expect(
    hashDomain({
      domain: { ...correct.domain, chainId: BigInt(correct.domain.chainId) },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
        ],
      },
    }),
  ).toBe("0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6");
  for (const wrong of [
    { ...correct, domain: { ...correct.domain, chainId: 1 } },
    { ...correct, message: { ...correct.message, accountChainId: 295n } },
  ]) {
    const signature = await fixture.signTypedData(wrong);
    const invalid = encodeAbiParameters(
      [{ type: "uint256" }, { type: "bytes" }],
      [expiry, signature],
    );
    await expect(
      discoverIdentity(name, {
        ...r,
        data: (k) => (k.includes("][") ? Promise.resolve(invalid) : r.data(k)),
      }),
    ).rejects.toThrow("consent");
  }
});
test("account with code uses ERC-1271 exclusively and expiry is inclusive", async () => {
  const r = await records();
  const i = await discoverIdentity(name, {
    ...r,
    hasCode: async () => true,
    validContractSignature: async (account, h, s) =>
      account === fixture.address && h.length === 66 && s.length === 132,
  });
  expect(i.account).toBe(fixture.address);
  await expect(
    discoverIdentity(name, { ...r, now: expiry + 1n }),
  ).rejects.toThrow("validity");
});
test("unsigned setup only supports existing fixtures and produces scoped resolver calls", () => {
  expect(() => fixtureName("heirloan.eth")).toThrow();
  const input = {
    name: "seed.heirloan.eth",
    context: "Heirloan seed",
    webEndpoint: "https://example.org/",
    paymentAddress,
    owner: fixture.address,
    account: fixture.address,
    expiresAt: expiry,
    signature: "0x12" as Hex,
  };
  const calls = setupCalls(input);
  expect(calls.standard).toHaveLength(3);
  expect(calls.data).toHaveLength(3);
  const abi = parseAbi(["function setData(bytes name,string key,bytes value)"]);
  const data = calls.data.map(
    (bytes) => decodeFunctionData({ abi, data: bytes }).args,
  );
  expect(data.map((d) => d[1])).toEqual([
    "accounts[296]",
    `accounts[296][${fixture.address.toLowerCase()}]`,
    "payment-preference",
  ]);
  expect(data[2]![2]).toBe(hederaUsdcPreference);
  expect(() =>
    setupCalls({ ...input, webEndpoint: "https://user:password@example.org" }),
  ).toThrow("HTTPS");
});
test("catalog sourcing rejects missing, mixed or ambiguous deployment rows", () => {
  const row = `<tr><td><a href="https://github.com/ensdomains/contracts-v2/blob/${"a".repeat(40)}/contracts/deployments/sepolia/UpgradableUniversalResolverProxy.json">Source</a></td><td>${fixture.address}</td></tr>`;
  expect(catalogResolver(row)).toBe(fixture.address);
  expect(() => catalogResolver(row + row)).toThrow();
  expect(() => catalogResolver(row.replace("sepolia", "mainnet"))).toThrow();
});
