import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult,
  getAddress, parseAbi, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { namehash } from "viem/ens";
import { catalogUrl, resolverAbi } from "../agent/src/identity/live";
import { accountListKey, hederaUsdcPreference, proofKey, proofTypes } from "../agent/src/identity/records";
import { projectOwner } from "../agent/src/name-sync/registry";
import { NameStore, seedAddress } from "../agent/src/name-sync/store";
import { NameSync } from "../agent/src/name-sync/worker";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
import { applicationWallet } from "./application-wallet";

const account = privateKeyToAccount(applicationWallet.privateKey).address;
const assignedName = "agent-10001.seed.heirloan.eth";
const watermark = "1796439489.000000009";
const hederaRpc = "https://hedera-name-fixture.invalid";
const sepoliaRpc = "https://sepolia-name-fixture.invalid";
const mirror = "https://testnet.mirrornode.hedera.com";
const [universal, root, eth, heirl, seed, resolver, factory] =
  [1, 2, 3, 4, 5, 6, 7].map((n) => getAddress(toHex(n, { size: 20 }))) as
  [Address, Address, Address, Address, Address, Address, Address];
const registryAbi = parseAbi([
  "function ROOT_REGISTRY() view returns (address)",
  "function getSubregistry(string label) view returns (address)",
  "function getState(uint256 id) view returns ((uint8 status,uint64 expiry,address latestOwner,uint256 tokenId,uint256 resource))",
  "function findResolver(bytes name) view returns (address resolver,bytes32 node,uint256 offset)",
]);
const resolveSelector = toFunctionSelector("resolve(bytes,bytes)");
const catalog = [
  ["UpgradableUniversalResolverProxy", universal], ["ETHRegistry", eth], ["VerifiableFactory", factory],
].map(([name, address]) =>
  '<tr><td><a href="https://github.com/ensdomains/contracts-v2/blob/' + "a".repeat(40) +
  '/contracts/deployments/sepolia/' + name + '.json">' + name + "</a></td><td>" + address + "</td></tr>",
).join("");
const subregistries: Record<string, Address> = { eth, heirloan: heirl, seed };

export async function startNameSyncFixture() {
  const db = new Database(":memory:");
  const sql = { exec: (query: string, ...args: (string | number | null)[]) =>
    db.query(query).all(...args) as Record<string, unknown>[] };
  const transactionSync = <T,>(fn: () => T) => db.transaction(fn)();
  let alarm: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let published = false;
  const state = { storage: {
    sql, transactionSync,
    getAlarm: async () => alarm,
    setAlarm: async (time: number) => {
      alarm = time;
      clearTimeout(timer);
      const delay = time - Date.now();
      if (delay < 1000) timer = setTimeout(() => {
        alarm = null;
        published = true;
        inFlight = object.alarm().catch((error) => {
          console.error("Local name alarm failed", error);
        });
      }, Math.max(0, delay));
    },
  } } as unknown as DurableObjectState;
  const store = new NameStore(sql, transactionSync);
  const product = deployment!.diamond;
  await store.scan(product, watermark, async () => ({
    logs: [{
      address: product, timestamp: watermark, index: 0,
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [0n, 5000n]),
      topics: encodeEventTopics({
        abi: heirloanAbi, eventName: "DelegationChanged",
        args: { parent: seedAddress, child: account, applicationId: toHex(1, { size: 32 }) },
      }) as Hex[],
    }],
    links: { next: null },
  }));
  store.bindLabel(account, "0.0.10001");
  store.progress(store.edge(account)!, assignedName, "pending", "Waiting for consent signed for this nested name", 300000);
  const object = new NameSync(state, {
    HEDERA_RPC_URL: hederaRpc, SEPOLIA_RPC_URL: sepoliaRpc, NAME_SYNC_MODE: "read-only",
  });

  function sepoliaCall(to: Address, data: Hex) {
    if (data.startsWith(resolveSelector)) {
      // The universal resolver wraps the encoded bytes of an individual text, data, or address read.
      const outer = decodeFunctionData({ abi: resolverAbi, data });
      assert(outer.functionName === "resolve");
      assert.equal(to, universal);
      const call = decodeFunctionData({ abi: resolverAbi, data: outer.args[1] });
      let inner: Hex;
      if (call.functionName === "text") {
        inner = encodeFunctionResult({ abi: resolverAbi, functionName: "text",
          result: call.args[1] === "agent-endpoint[web]" ? "https://example.invalid/agent" : "Browser fixture" });
      } else if (call.functionName === "addr") {
        inner = encodeFunctionResult({ abi: resolverAbi, functionName: "addr", result: account });
      } else if (call.functionName === "data") {
        const key = call.args[1];
        const proof = published ? store.proof(account) : null;
        const bytes = key === accountListKey ? encodeAbiParameters([{ type: "address" }], [account])
          : key === "payment-preference" ? hederaUsdcPreference
            : key === proofKey(account) && proof ? encodeAbiParameters(proofTypes, [BigInt(proof.expiresAt), proof.signature])
              : "0x";
        inner = encodeFunctionResult({ abi: resolverAbi, functionName: "data", result: bytes });
      } else {
        throw Error("Unexpected name record read " + call.functionName);
      }
      return encodeFunctionResult({ abi: resolverAbi, functionName: "resolve", result: [inner, resolver] });
    }
    const call = decodeFunctionData({ abi: registryAbi, data });
    switch (call.functionName) {
      case "ROOT_REGISTRY": return encodeFunctionResult({ abi: registryAbi, functionName: "ROOT_REGISTRY", result: root });
      case "getSubregistry": {
        const result = subregistries[call.args[0]];
        assert(result);
        return encodeFunctionResult({ abi: registryAbi, functionName: "getSubregistry", result });
      }
      case "getState":
        assert.equal(to, seed);
        return encodeFunctionResult({ abi: registryAbi, functionName: "getState", result: {
          status: 2, expiry: 1900000000n, latestOwner: projectOwner, tokenId: 1n, resource: 1n,
        } });
      case "findResolver": return encodeFunctionResult({ abi: registryAbi, functionName: "findResolver",
        result: [resolver, namehash(assignedName), 0n] });
    }
  }

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href === catalogUrl) return new Response(catalog);
    if (url.origin === mirror && url.pathname === "/api/v1/blocks")
      return Response.json({ blocks: [{ number: 54, timestamp: { to: watermark } }] });
    if (url.origin !== hederaRpc && url.origin !== sepoliaRpc) return originalFetch(input, init);
    const req = await new Request(input, init).json() as { method: string; id: number; params: { data: Hex; to: Address }[] };
    let result: string;
    switch (req.method) {
      case "eth_chainId": result = url.origin === hederaRpc ? "0x128" : "0xaa36a7"; break;
      case "eth_blockNumber": result = url.origin === hederaRpc ? "0x36" : "0x54"; break;
      case "eth_getCode":
        assert.equal(url.origin, hederaRpc);
        result = "0x";
        break;
      case "eth_call": {
        const { data, to } = req.params[0]!;
        if (url.origin === sepoliaRpc) result = sepoliaCall(getAddress(to), data);
        else {
          assert.equal(getAddress(to), product);
          assert.deepEqual(decodeFunctionData({ abi: heirloanAbi, data }), { functionName: "account", args: [account] });
          result = encodeFunctionResult({ abi: heirloanAbi, functionName: "account", result: {
            parent: seedAddress, depth: 1, incoming: 5000n, outgoing: 0n,
            base: 0n, earned: 0n, debt: 0n, limit: 5000n, activeLoan: 0n,
          } });
        }
        break;
      }
      default: throw Error("Unexpected name RPC " + req.method);
    }
    return Response.json({ jsonrpc: "2.0", id: req.id, result });
  }) as typeof fetch;

  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/evidence")
        return Response.json({ proof: store.proof(account), edge: store.edge(account), published });
      return object.fetch(request);
    },
  });
  return {
    url: server.url.origin,
    async stop() {
      clearTimeout(timer);
      await inFlight;
      await server.stop(true);
      globalThis.fetch = originalFetch;
      db.close();
    },
  };
}
