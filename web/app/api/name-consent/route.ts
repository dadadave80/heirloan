import { getAddress, isAddress, zeroAddress } from "viem";
import { boundedBody } from "../../../../agent/src/intake/intake";
import { isNestedName } from "../../../lib/name-consent";
import { nameGatewayError, nameProxy } from "../../../lib/name-gateway";
import { acceptsRequestOrigin } from "../../../lib/request-origin";

export async function POST(request: Request) {
  if (!acceptsRequestOrigin(request))
    return nameGatewayError("Consent must be submitted from this site.", 403);
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
    return nameGatewayError("Expected JSON consent.", 415);

  let body: unknown;
  try {
    body = await boundedBody(request);
  } catch {
    return nameGatewayError("Invalid or oversized consent body.", 400);
  }
  if (!body || typeof body !== "object" ||
      Object.keys(body).sort().join(",") !== "account,expiresAt,name,signature")
    return nameGatewayError("Unexpected consent fields.", 400);
  const { account, expiresAt, name, signature } = body as Record<string, unknown>;
  if (typeof account !== "string" || !isAddress(account) || getAddress(account) === zeroAddress ||
      typeof expiresAt !== "string" || !/^[1-9]\d{0,12}$/.test(expiresAt) ||
      !isNestedName(name) || typeof signature !== "string" ||
      signature.length > 4100 || !/^0x(?:[0-9a-f]{2})+$/i.test(signature))
    return nameGatewayError("Invalid nested-name proof.", 400);

  return nameProxy("/name-sync/consent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ account: getAddress(account), expiresAt, name, signature }),
  });
}
