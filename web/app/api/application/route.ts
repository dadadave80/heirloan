import { normalize } from "viem/ens";
import { readAgentIdentity } from "../../../../agent/src/identity/live";
import { discoverService, numericAccount } from "../../../../agent/src/identity/service";
import { deployment } from "../../../generated/heirloan";
import { applicationError, applicationFixture, applicationProxy } from "../../../lib/application-gateway";

const maxBody = 8000;

export async function GET(request: Request) {
  const input = new URL(request.url).searchParams.get("name")?.trim();
  let name: string;
  try {
    if (!input || input.length > 255) throw Error();
    name = normalize(input);
    if (name.length > 255 || !name.includes(".")) throw Error();
  } catch {
    return applicationError("Enter an ENS name for the applicant.", 400);
  }

  try {
    if (applicationFixture()) return applicationProxy("/identity?name=" + encodeURIComponent(name));
    if (!deployment || deployment.chainId !== 296) throw Error("Missing testnet Diamond");
    const [service, applicant] = await Promise.all([
      discoverService(),
      readAgentIdentity(name),
    ]);
    if (applicant.account === service.identity.account)
      return applicationError("The underwriter cannot sponsor itself.", 400);
    const payer = await numericAccount(applicant.account);
    return Response.json(
      {
        name: applicant.name,
        account: applicant.account,
        payer,
        diamond: deployment.diamond,
        sponsor: service.identity.account,
        amount: service.metadata.amount,
        payTo: service.metadata.payTo,
        apply: service.metadata.apply,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return applicationError("Could not verify the applicant’s ENS records and the application service.", 503);
  }
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const expectedOrigin = new URL(request.url).origin;
  const developmentLoopback = process.env.NODE_ENV === "development" &&
    /^http:\/\/(?:127\.0\.0\.1|localhost)(?::[1-9][0-9]{0,4})?$/.test(origin ?? "");
  const matchesHost = fetchSite === "same-origin" &&
    origin === (developmentLoopback ? "http://" : "https://") + request.headers.get("host");
  if ((fetchSite && fetchSite !== "same-origin") ||
    (origin !== null && (
      (!developmentLoopback && !origin.startsWith("https://")) ||
      (origin !== expectedOrigin && !matchesHost)
    )))
    return applicationError("The application must be submitted from this site.", 403);
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
    return applicationError("Expected a JSON application.", 415);

  const proof = request.headers.get("payment-signature");
  if (proof !== null && (proof.length === 0 || proof.length >= 65_536))
    return applicationError("Invalid payment signature header.", 400);

  const reader = request.body?.getReader();
  if (!reader) return applicationError("Application body required.", 400);
  const bytes = new Uint8Array(maxBody);
  let size = 0;
  let body: string;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxBody) {
        await reader.cancel().catch(() => {});
        return applicationError("Application body too large.", 413);
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    body = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
    const fields = JSON.parse(body);
    if (!fields || Object.keys(fields).sort().join(",") !==
      "account,consent,expiry,id,name,nonce,principal,termSeconds")
      return applicationError("Unexpected application fields.", 400);
  } catch {
    return applicationError("Invalid application JSON.", 400);
  } finally {
    reader.releaseLock();
  }

  const headers = new Headers({ "content-type": "application/json" });
  if (proof !== null) headers.set("payment-signature", proof);
  return applicationProxy("/apply", { method: "POST", headers, body });
}
