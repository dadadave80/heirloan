import {
  bytesToHex,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  hashTypedData,
  hexToBytes,
  recoverAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { namehash, normalize } from "viem/ens";
import { hederaTestnet, sepolia } from "viem/chains";

// ERC-7930 v1, eip155, chain 296, native HTS USDC via its ERC-20 address (0.0.429274).
export const hederaUsdcPreference =
  "0x00010000020128140000000000000000000000000000000000068cda";
export const accountListKey = `accounts[${hederaTestnet.id}]`;
export const proofKey = (account: Address) =>
  `${accountListKey}[${account.toLowerCase()}]`;
export const proofTypes = [{ type: "uint256" }, { type: "bytes" }] as const;
export const hederaCoinType = 0x80000000n + BigInt(hederaTestnet.id);
const maxConsentWindow = 2n * 365n * 86400n;

export function consentData(name: string, account: Address, expiresAt: bigint) {
  return {
    domain: {
      name: "ENS Name Owned Accounts",
      version: "1",
      chainId: sepolia.id,
    },
    primaryType: "Consent",
    types: {
      Consent: [
        { name: "node", type: "bytes32" },
        { name: "accountChainId", type: "uint256" },
        { name: "account", type: "address" },
        { name: "expiresAt", type: "uint256" },
      ],
    },
    message: {
      node: namehash(normalize(name)),
      accountChainId: BigInt(hederaTestnet.id),
      account,
      expiresAt,
    },
  } as const;
}

// Heirloan only selects an asset if it can validate the entire preference list.
export function preferenceContainsUsdc(record: Hex) {
  const bytes = hexToBytes(record);
  let match = false;
  for (let offset = 0; offset < bytes.length; ) {
    const start = offset;
    if (
      bytes.length - offset < 6 ||
      bytes[offset++] !== 0 ||
      bytes[offset++] !== 1
    )
      throw Error("Invalid ERC-7930 entry");
    if (bytes[offset++] !== 0 || bytes[offset++] !== 0)
      throw Error("Unsupported payment preference namespace");
    const refLength = bytes[offset++]!;
    if (
      !refLength ||
      refLength > 32 ||
      offset + refLength >= bytes.length ||
      (refLength > 1 && bytes[offset] === 0)
    )
      throw Error("Invalid eip155 chain reference");
    offset += refLength;
    const length = bytes[offset++]!;
    if ((length !== 20 && length !== 0) || offset + length > bytes.length)
      throw Error("Invalid eip155 asset address");
    offset += length;
    if (bytesToHex(bytes.slice(start, offset)) === hederaUsdcPreference)
      match = true;
  }
  return match;
}

export type IdentityReader = {
  now: bigint;
  text: (key: string) => Promise<string | null>;
  data: (key: string) => Promise<Hex>;
  paymentAddress: () => Promise<Address | null>;
  hasCode: (account: Address) => Promise<boolean>;
  validContractSignature: (
    account: Address,
    digest: Hex,
    signature: Hex,
  ) => Promise<boolean>;
};

export function safeWebUrl(value: string | null) {
  if (!value) throw Error("Missing agent web endpoint");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("Expected HTTPS agent web endpoint without credentials");
  return url.href;
}

export async function verifyProof(
  name: string,
  account: Address,
  proof: Hex,
  reader: Pick<IdentityReader, "now" | "hasCode" | "validContractSignature">,
) {
  if (proof === "0x") throw Error("Missing operating account consent");
  const [expiresAt, signature] = decodeAbiParameters(proofTypes, proof);
  if (
    encodeAbiParameters(proofTypes, [expiresAt, signature]).toLowerCase() !==
      proof.toLowerCase() ||
    !expiresAt ||
    signature === "0x" ||
    reader.now >= expiresAt ||
    expiresAt - reader.now > maxConsentWindow
  )
    throw Error("Invalid consent encoding or validity window");
  const hash = hashTypedData(consentData(name, account, expiresAt));
  const valid = (await reader.hasCode(account))
    ? await reader.validContractSignature(account, hash, signature)
    : (await recoverAddress({ hash, signature })).toLowerCase() ===
      account.toLowerCase();
  if (!valid) throw Error("Invalid operating account consent");
  return expiresAt;
}

export async function discoverIdentity(input: string, reader: IdentityReader) {
  const name = normalize(input);
  const [context, endpoint, accounts, preference, recipient] =
    await Promise.all([
      reader.text("agent-context"),
      reader.text("agent-endpoint[web]"),
      reader.data(accountListKey),
      reader.data("payment-preference"),
      reader.paymentAddress(),
    ]);
  if (!context?.trim()) throw Error("Missing agent context");
  const webEndpoint = safeWebUrl(endpoint);
  // ENS permits many accounts. A loan application must identify exactly one operable account.
  if (!/^0x0{24}[a-fA-F0-9]{40}$/.test(accounts))
    throw Error("Expected exactly one Hedera operating account");
  const account = getAddress("0x" + accounts.slice(-40));
  if (account === zeroAddress) throw Error("Zero operating account");
  const expiresAt = await verifyProof(
    name,
    account,
    await reader.data(proofKey(account)),
    reader,
  );
  if (!preferenceContainsUsdc(preference))
    throw Error("No explicit Hedera testnet USDC preference");
  if (!recipient || getAddress(recipient) === zeroAddress)
    throw Error("Missing Hedera payment address");
  return {
    name,
    context,
    webEndpoint,
    account,
    expiresAt,
    paymentAddress: getAddress(recipient),
    asset: "0.0.429274",
    network: "hedera:testnet",
  } as const;
}
