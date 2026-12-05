import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export function requireTestnetKeystore(file: File) {
  if (!file.size || file.size > 65_536)
    throw Error("Select an encrypted testnet keystore JSON file up to 64 KiB.");
}

export async function unlockTestnetKeystore(file: File, password: string) {
  requireTestnetKeystore(file);
  try {
    const { decryptKeystoreJson, isKeystoreJson } = await import("ethers");
    const json = await file.text();
    if (!isKeystoreJson(json)) throw Error("Expected an encrypted keystore");
    const decrypted = await decryptKeystoreJson(json, password);
    return privateKeyToAccount(decrypted.privateKey as Hex);
  } catch {
    throw Error("Could not unlock the encrypted keystore. Check the file and password.");
  }
}
