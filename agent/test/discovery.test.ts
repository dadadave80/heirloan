import { expect, test } from "bun:test";
import type { Request as CFRequest } from "@cloudflare/workers-types";
import worker from "../src/intake/worker";

test("the ENS service URL and paid endpoint expose the same public terms before a payment", async () => {
  const origin = "https://agent.heirloan.workers.dev";
  const env = {
    PUBLIC_ORIGIN: origin,
    APPLICATION_SELLER: "0.0.11736783",
    APPLICATION_FEE_UNITS: "1000",
  } as Parameters<typeof worker.fetch>[1];
  const get = (path: string) =>
    worker.fetch(new Request(origin + path) as unknown as CFRequest, env);
  const home = await get("/");
  const direct = await get("/apply");
  expect(home.status).toBe(200);
  const terms = await home.json();
  expect(await direct.json()).toEqual(terms);
  expect(terms).toEqual({
    v: 1,
    name: "Heirloan",
    network: "hedera:testnet",
    chainId: 296,
    asset: "0.0.429274",
    decimals: 6,
    amount: "1000",
    payTo: "0.0.11736783",
    method: "POST",
    apply: origin + "/apply",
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
    status: origin + "/applications/{id}",
  });
  expect((await get("/elsewhere")).status).toBe(404);
  expect(
    (
      await worker.fetch(new Request(origin) as unknown as CFRequest, {
        ...env,
        APPLICATION_FEE_UNITS: "-1",
      })
    ).status,
  ).toBe(503);
});
