import { expect, test } from "bun:test";
import { discoverService, seedName } from "../src/identity/service";
const address = "0x2222222222222222222222222222222222222222";
const url = "https://agent.heirloan.workers.dev/apply";
const metadata = {
  v: 1,
  name: "Heirloan",
  network: "hedera:testnet",
  chainId: 296,
  asset: "0.0.429274",
  decimals: 6,
  amount: "1000",
  payTo: "0.0.123",
  method: "POST",
  apply: url,
  status: "https://agent.heirloan.workers.dev/applications/{id}",
  fields: [
    "name",
    "account",
    "principal",
    "termSeconds",
    "nonce",
    "expiry",
    "id",
    "consent",
  ],
};
const read = async () =>
  ({
    name: seedName,
    webEndpoint: url,
    account: address,
    paymentAddress: address,
    asset: "0.0.429274",
    network: "hedera:testnet",
    context: "Lending",
    expiresAt: 3n,
    hederaBlock: 4n,
    ensBlock: 5n,
  }) as const;
const get = async (s: string) =>
  s === url
    ? metadata
    : { account: "0.0.123", evm_address: address, deleted: false };
test("ENS discovery verifies live account alias and published terms", async () => {
  expect((await discoverService(seedName, read, get)).metadata).toEqual(
    metadata,
  );
});
test("unrecognized record URL is rejected before any external request", async () => {
  let n = 0;
  await expect(
    discoverService(
      seedName,
      async () => ({ ...(await read()), webEndpoint: "https://example.com/" }),
      async () => {
        n++;
        return null;
      },
    ),
  ).rejects.toThrow("approved");
  expect(n).toBe(0);
});
test("mismatched price, recipient, network, payment address or status URL fails", async () => {
  for (const override of [
    { amount: "1001" },
    { payTo: "0.0.321" },
    { network: "hedera:mainnet" },
    { status: "https://elsewhere.example" },
  ])
    await expect(
      discoverService(seedName, read, async (s) =>
        s === url ? { ...metadata, ...override } : get(s),
      ),
    ).rejects.toThrow("terms");
  await expect(
    discoverService(seedName, read, async (s) =>
      s === url
        ? metadata
        : { account: "0.0.123", deleted: true, evm_address: address },
    ),
  ).rejects.toThrow("alias");
});
