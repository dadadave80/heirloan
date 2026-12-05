const worker = "https://agent.heirloan.workers.dev";
const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export function nameGatewayError(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: noStore });
}

export async function nameProxy(path: string, init?: RequestInit) {
  try {
    const fixture = process.env.NODE_ENV === "development"
      ? process.env.HEIRLOAN_NAME_SYNC_FIXTURE_URL
      : undefined;
    if (fixture && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/.test(fixture))
      throw Error("Expected a loopback name fixture");
    const origin = fixture ? new URL(fixture).origin : worker;
    const upstream = await fetch(origin + path, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    const type = upstream.headers.get("content-type")?.split(";")[0]?.trim();
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        ...noStore,
        "content-type": type === "application/json" ? type : "text/plain; charset=utf-8",
      },
    });
  } catch {
    return nameGatewayError("The name register is temporarily unavailable.", 503);
  }
}
