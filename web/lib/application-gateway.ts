const origin = "https://agent.heirloan.workers.dev";
const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export function applicationFixture(): string | undefined {
  const fixture = process.env.NODE_ENV === "development"
    ? process.env.HEIRLOAN_APPLICATION_FIXTURE_URL
    : undefined;
  if (!fixture) return;
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/.test(fixture))
    throw Error("Expected a loopback application fixture");
  return new URL(fixture).origin;
}

export function applicationError(message: string, status: number) {
  return new Response(message, { status, headers: noStore });
}

export async function applicationProxy(path: string, init?: RequestInit) {
  try {
    const upstream = await fetch((applicationFixture() ?? origin) + path, {
      ...init,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    const headers = new Headers(noStore);
    const type = upstream.headers.get("content-type")?.split(";")[0]?.trim();
    headers.set("content-type", type === "application/json" ? type : "text/plain; charset=utf-8");
    for (const name of ["payment-required", "payment-response"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return applicationError("Application service is temporarily unavailable.", 503);
  }
}
