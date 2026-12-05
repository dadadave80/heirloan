import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { normalize } from "viem/ens";
import type { NameProof } from "../../agent/src/name-sync/store";

export const nameConsentDays = 30;

export function isNestedName(name: unknown): name is string {
  if (typeof name !== "string" || name.length > 255 || !name.endsWith(".seed.heirloan.eth"))
    return false;
  try {
    return normalize(name) === name;
  } catch {
    return false;
  }
}

export type NameAssignment = {
  name: string | null;
  account: Address;
  parent: Address;
  status: string;
  detail?: string;
};

const api = "/api/name-consent";

export async function getNameAssignment(account: Address): Promise<NameAssignment> {
  const response = await fetch(api + "/" + account, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 404)
    throw Error("No confirmed delegation is indexed for this account.");
  if (!response.ok) throw Error("The name register is temporarily unavailable. Try again.");
  const edge = await response.json() as NameAssignment;
  if (!edge || !isAddress(edge.account) || getAddress(edge.account) !== getAddress(account) ||
      !isAddress(edge.parent) || getAddress(edge.parent) === zeroAddress ||
      getAddress(edge.parent) === getAddress(account) ||
      (edge.name !== null && !isNestedName(edge.name)) || typeof edge.status !== "string")
    throw Error("The name register returned an invalid assignment.");
  return {
    account: getAddress(edge.account),
    parent: getAddress(edge.parent),
    name: edge.name,
    status: edge.status,
    detail: typeof edge.detail === "string" ? edge.detail : undefined,
  };
}

export async function submitNameConsent(proof: NameProof) {
  let response: Response;
  try {
    response = await fetch(api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(proof),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw Error("Consent submission could not be confirmed. Check verification before trying again.");
  }
  if (response.status === 409)
    throw Error("The assigned name changed. Review the current assignment before signing again.");
  if (response.status !== 202)
    throw Error("Consent submission could not be confirmed. Check verification before trying again.");
  const result = await response.json() as { name?: string; status?: string };
  if (result.name !== proof.name || result.status !== "pending")
    throw Error("The service did not confirm this consent. Check verification before trying again.");
}
