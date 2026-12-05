import { afterEach, expect, spyOn, test } from "bun:test";
import { POST } from "../web/app/api/application/route";
import { GET as status } from "../web/app/api/application/[id]/route";

const local = "https://heirloan.vercel.app/api/application";
const worker = "https://agent.heirloan.workers.dev";
const id = "0x" + "1".repeat(64);
const body = JSON.stringify({
  name: "applicant.seed.heirloan.eth",
  account: "0x" + "2".repeat(40),
  principal: 10_000,
  termSeconds: 7200,
  nonce: "0x" + "3".repeat(64),
  expiry: 1_800_000_000,
  id,
  consent: "0x" + "4".repeat(130),
});
const post = (payload: string, headers: Record<string, string> = {}) =>
  new Request(local, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: payload,
  });

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | undefined;
afterEach(() => fetchSpy?.mockRestore());

test("application gateway forwards the same body and only the outgoing x402 header", async () => {
  fetchSpy = spyOn(globalThis, "fetch");
  fetchSpy.mockResolvedValueOnce(Response.json({ memo: "heirloan:apply:" + id }, {
    status: 402,
    headers: { "payment-required": "challenge", "set-cookie": "private=1" },
  }));
  fetchSpy.mockResolvedValueOnce(Response.json({ applicationId: id }, {
    status: 202,
    headers: { "payment-response": "receipt" },
  }));

  const challenged = await POST(post(body, { origin: new URL(local).origin }));
  expect(challenged.status).toBe(402);
  expect(challenged.headers.get("payment-required")).toBe("challenge");
  expect(challenged.headers.get("set-cookie")).toBeNull();
  const accepted = await POST(post(body, { "payment-signature": "proof", cookie: "session=1" }));
  expect(accepted.status).toBe(202);
  expect(accepted.headers.get("payment-response")).toBe("receipt");
  for (const [url, options] of fetchSpy.mock.calls) {
    expect(url).toBe(worker + "/apply");
    expect(options?.body).toBe(body);
    expect(options?.redirect).toBe("error");
    expect(new Headers(options?.headers).has("cookie")).toBe(false);
  }
  expect(new Headers(fetchSpy.mock.calls[1]?.[1]?.headers).get("payment-signature")).toBe("proof");
});

test("application gateway rejects cross-origin requests, unknown fields and oversized bodies", async () => {
  fetchSpy = spyOn(globalThis, "fetch");
  expect((await POST(post(body, { origin: "https://outside.example" }))).status).toBe(403);
  expect((await POST(post(JSON.stringify({ ...JSON.parse(body), extra: true })))).status).toBe(400);
  expect((await POST(post(" ".repeat(8001)))).status).toBe(413);
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("application gateway accepts Next's internal hostname mismatch only for the exact development loopback host", async () => {
  fetchSpy = spyOn(globalThis, "fetch");
  fetchSpy.mockResolvedValueOnce(Response.json({ applicationId: id }, { status: 202 }));
  const request = (fetchSite = "same-origin") => new Request("http://localhost:3333/api/application", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "host": "127.0.0.1:3333",
      "origin": "http://127.0.0.1:3333",
      "sec-fetch-site": fetchSite,
    },
    body,
  });
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "development";
    expect((await POST(request())).status).toBe(202);
    expect((await POST(request("same-site"))).status).toBe(403);
    process.env.NODE_ENV = "production";
    expect((await POST(request())).status).toBe(403);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("status accepts an application ID and forwards only to its fixed worker path", async () => {
  fetchSpy = spyOn(globalThis, "fetch");
  fetchSpy.mockResolvedValueOnce(Response.json({ applicationId: id }, {
    headers: { "payment-response": "receipt" },
  }));
  const request = new Request(local + "/" + id);
  const response = await status(request, { params: Promise.resolve({ id }) });
  expect(response.status).toBe(200);
  expect(response.headers.get("payment-response")).toBe("receipt");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(fetchSpy.mock.calls[0]?.[0]).toBe(worker + "/applications/" + id);
  expect((await status(request, { params: Promise.resolve({ id: "../apply" }) })).status).toBe(400);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});
