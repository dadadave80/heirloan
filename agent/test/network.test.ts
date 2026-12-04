import { expect, test } from "bun:test";
import { custom } from "viem";
import { verifyNetwork } from "../src/network";

test("accepts the Hedera testnet RPC and rejects Hedera mainnet", async () => {
  function rpc(chainId: string) {
    return custom({ request: async ({ method }) => {
      expect(method).toBe("eth_chainId");
      return chainId;
    } });
  }
  expect(await verifyNetwork(rpc("0x128"))).toBe(296);
  await expect(verifyNetwork(rpc("0x127"))).rejects.toThrow("received 295");
});
