import { afterEach, expect, spyOn, test } from "bun:test";
import { POST } from "../web/app/api/name-consent/route";
import { GET } from "../web/app/api/name-consent/[account]/route";

const local = "https://heirloan.vercel.app";
const worker = "https://agent.heirloan.workers.dev";
const proof = {
  account: "0x0000000000000000000000000000000000000111",
  name: "agent-123.seed.heirloan.eth",
  expiresAt: "1800000000",
  signature: "0x" + "a".repeat(130),
};
const request = (body: unknown, origin = local) => new Request(local + "/api/name-consent", {
  method: "POST",
  headers: { "content-type": "application/json", "cookie": "ignored=1", origin },
  body: JSON.stringify(body),
});
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | undefined;
afterEach(() => fetchSpy?.mockRestore());

test("nested consent forwards only public proof fields to the fixed Worker", async () => {
  fetchSpy = spyOn(globalThis, "fetch");
  fetchSpy.mockResolvedValueOnce(Response.json({ name: proof.name, status: "pending" }, {
    status: 202,
    headers: { "set-cookie": "ignored=1" },
  }));
  const response = await POST(request(proof));
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ name: proof.name, status: "pending" });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  const [url, init] = fetchSpy.mock.calls[0]!;
  expect(url).toBe(worker + "/name-sync/consent");
  expect(init?.redirect).toBe("error");
  expect(JSON.parse(String(init?.body))).toEqual(proof);
  expect(new Headers(init?.headers).has("cookie")).toBe(false);
});

test("nested consent rejects unrelated names, unexpected fields and cross-origin requests", async () => {
  fetchSpy = spyOn(globalThis, "fetch");
  expect((await POST(request({ ...proof, name: "agent-123.other.eth" }))).status).toBe(400);
  expect((await POST(request({ ...proof, signature: "0x123" }))).status).toBe(400);
  expect((await POST(request({ ...proof, password: "never forwarded" }))).status).toBe(400);
  expect((await POST(request(proof, "https://outside.example"))).status).toBe(403);
  expect((await POST(request(" ".repeat(8001)))).status).toBe(400);
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("name status accepts only an EVM account and bypasses dev overrides in production", async () => {
  fetchSpy = spyOn(globalThis, "fetch");
  fetchSpy.mockResolvedValueOnce(Response.json({ account: proof.account }));
  const previousMode = process.env.NODE_ENV;
  const previousFixture = process.env.HEIRLOAN_NAME_SYNC_FIXTURE_URL;
  try {
    process.env.NODE_ENV = "production";
    process.env.HEIRLOAN_NAME_SYNC_FIXTURE_URL = "http://127.0.0.1:1111";
    const req = new Request(local + "/api/name-consent/" + proof.account);
    expect((await GET(req, { params: Promise.resolve({ account: "../consent" }) })).status).toBe(400);
    expect((await GET(req, { params: Promise.resolve({ account: proof.account }) })).status).toBe(200);
    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([worker + "/name-sync/" + proof.account]);
  } finally {
    if (previousMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousMode;
    if (previousFixture === undefined) delete process.env.HEIRLOAN_NAME_SYNC_FIXTURE_URL;
    else process.env.HEIRLOAN_NAME_SYNC_FIXTURE_URL = previousFixture;
  }
});
