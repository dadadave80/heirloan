export function acceptsRequestOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const expectedOrigin = new URL(request.url).origin;
  const developmentLoopback = process.env.NODE_ENV === "development" &&
    /^http:\/\/(?:127\.0\.0\.1|localhost)(?::[1-9][0-9]{0,4})?$/.test(origin ?? "");
  const matchesHost = fetchSite === "same-origin" &&
    origin === (developmentLoopback ? "http://" : "https://") + request.headers.get("host");
  return (!fetchSite || fetchSite === "same-origin") &&
    (origin === null || (
      (developmentLoopback || origin.startsWith("https://")) &&
      (origin === expectedOrigin || matchesHost)
    ));
}
