import {
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  recoverTypedDataAddress,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { normalize } from "viem/ens";

export class InputError extends Error {}
export function demand(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InputError(message);
}
export const nativeAccount = /^0\.0\.[1-9][0-9]{0,17}$/;
export const hashPattern = /^0x[0-9a-f]{64}$/;
export type Deployment = { diamond: Address; sponsor: Address };
export type Fields = {
  name: string;
  account: Address;
  principal: number;
  termSeconds: number;
  nonce: Hex;
  expiry: number;
};
export type Application = Fields & { id: Hex; consent: Hex };

export function applicationId(f: Fields, c: Deployment): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        { type: "bytes32" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint64" },
        { type: "bytes32" },
        { type: "uint64" },
      ],
      [
        keccak256(stringToHex("Heirloan application v1")),
        296n,
        c.diamond,
        c.sponsor,
        keccak256(stringToHex(f.name)),
        f.account,
        BigInt(f.principal),
        BigInt(f.termSeconds),
        f.nonce,
        BigInt(f.expiry),
      ],
    ),
  );
}
export function sponsorship(
  account: Address,
  id: Hex,
  expiry: number,
  c: Deployment,
) {
  return {
    domain: {
      name: "Heirloan",
      version: "1",
      chainId: 296,
      verifyingContract: c.diamond,
    },
    primaryType: "Sponsorship",
    types: {
      Sponsorship: [
        { name: "sponsor", type: "address" },
        { name: "child", type: "address" },
        { name: "applicationId", type: "bytes32" },
        { name: "expiry", type: "uint64" },
      ],
    },
    message: {
      sponsor: c.sponsor,
      child: account,
      applicationId: id,
      expiry: BigInt(expiry),
    },
  } as const;
}
export async function parseApplication(
  body: unknown,
  c: Deployment,
  now?: number,
): Promise<Application> {
  demand(body && typeof body === "object", "Expected an application object");
  const f = body as Application;
  demand(
    Object.keys(body).sort().join(",") ===
      "account,consent,expiry,id,name,nonce,principal,termSeconds",
    "Unexpected application fields",
  );
  demand(
    typeof f.name === "string" &&
      f.name.length <= 255 &&
      f.name.includes(".") &&
      normalize(f.name) === f.name,
    "Expected normalized ENS name",
  );
  demand(
    typeof f.account === "string" &&
      isAddress(f.account) &&
      BigInt(f.account) !== 0n,
    "Invalid operating account",
  );
  demand(
    Number.isSafeInteger(f.principal) &&
      f.principal > 0 &&
      f.principal <= 100_000 &&
      f.termSeconds === 7200,
    "Unsupported loan amount or term",
  );
  demand(
    hashPattern.test(f.nonce) &&
      hashPattern.test(f.id) &&
      Number.isSafeInteger(f.expiry) &&
      f.expiry > 0,
    "Invalid application nonce, ID or expiry",
  );
  if (now !== undefined)
    demand(
      now < f.expiry && f.expiry <= now + 86400,
      "Sponsorship consent outside intake window",
    );
  const account = getAddress(f.account);
  demand(
    f.id === applicationId({ ...f, account }, c),
    "Application ID does not bind the requested terms",
  );
  demand(
    typeof f.consent === "string" && /^0x[\da-fA-F]{130}$/.test(f.consent),
    "Invalid sponsorship signature",
  );
  let recovered: Address;
  try {
    recovered = await recoverTypedDataAddress({
      ...sponsorship(account, f.id, f.expiry, c),
      signature: f.consent,
    });
  } catch {
    throw new InputError("Invalid sponsorship signature");
  }
  demand(recovered === account, "Sponsorship signature does not match account");
  return {
    name: f.name,
    account,
    principal: f.principal,
    termSeconds: f.termSeconds,
    nonce: f.nonce,
    expiry: f.expiry,
    id: f.id,
    consent: f.consent,
  };
}
