import { formatUnits, getAddress, parseUnits, zeroAddress, type Address } from "viem";

export function readAddress(input: string): Address {
  try {
    const address = getAddress(input.trim());
    if (address !== zeroAddress) return address;
  } catch {
    // Use the same error for missing, malformed and zero addresses.
  }
  throw Error("Enter a valid nonzero Hedera EVM address.");
}

export function parseMoney(input: string, allowZero = false): bigint {
  if (!/^(?:\d{1,72}(?:\.\d{1,6})?|\.\d{1,6})$/.test(input.trim()))
    throw Error("Enter a test USDC amount with up to six decimal places.");
  const value = parseUnits(input.trim(), 6);
  if (value >= 2n ** 256n || (!allowZero && value === 0n))
    throw Error("Enter a test USDC amount within the supported range.");
  return value;
}

export function money(units: bigint) {
  return formatUnits(units, 6) + " test USDC";
}
