import {
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  isHex,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { normalize, packetToBytes } from "viem/ens";
import {
  accountListKey,
  hederaCoinType,
  hederaUsdcPreference,
  proofKey,
  proofTypes,
  safeWebUrl,
} from "./records";
function nonzero(input: string) {
  const a = getAddress(input);
  if (a === zeroAddress) throw Error("Expected nonzero address");
  return a;
}
export const setters = parseAbi([
  "function setData(bytes name,string key,bytes value)",
  "function setAddress(bytes name,uint256 coinType,bytes value)",
  "function setText(bytes name,string key,string value)",
  "function multicall(bytes[] calls) returns(bytes[])",
]);

export type Setup = {
  name: string;
  owner: Address;
  account: Address;
  paymentAddress: Address;
  context: string;
  webEndpoint: string;
  expiresAt: bigint;
  signature: Hex;
};

export function recordCalls(input: Setup) {
  const dns = toHex(packetToBytes(normalize(input.name)));
  if (
    !input.context?.trim() ||
    !isHex(input.signature) ||
    input.signature === "0x"
  )
    throw Error("Missing context or signed consent");
  const setData = (key: string, value: Hex) =>
    encodeFunctionData({
      abi: setters,
      functionName: "setData",
      args: [dns, key, value],
    });
  const texts = [
    ["agent-context", input.context],
    ["agent-endpoint[web]", safeWebUrl(input.webEndpoint)],
  ] as const;
  return {
    standard: [
      ...texts.map(([key, val]) =>
        encodeFunctionData({
          abi: setters,
          functionName: "setText",
          args: [dns, key, val],
        }),
      ),
      encodeFunctionData({
        abi: setters,
        functionName: "setAddress",
        args: [dns, hederaCoinType, nonzero(input.paymentAddress)],
      }),
    ],
    data: [
      setData(
        accountListKey,
        encodeAbiParameters([{ type: "address" }], [nonzero(input.account)]),
      ),
      setData(
        proofKey(input.account),
        encodeAbiParameters(proofTypes, [input.expiresAt, input.signature]),
      ),
      setData("payment-preference", hederaUsdcPreference),
    ],
  };
}
