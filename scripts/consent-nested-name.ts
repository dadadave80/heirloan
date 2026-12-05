// A project subname needs its own ENSIP-28 proof, even when the applicant has another ENS identity.
import { Wallet } from "ethers";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { privateKeyToAccount } from "viem/accounts";
import { isAddress, type Hex } from "viem";
import { consentData } from "../agent/src/identity/records";
import { discoverService } from "../agent/src/identity/service";
const args = parseArgs({
  options: {
    keystore: { type: "string" },
    "password-file": { type: "string" },
    publish: { type: "boolean" },
  },
}).values;
if (!args.keystore || !args["password-file"])
  throw Error("Supply the applicant’s encrypted keystore and password file");
const service = await discoverService();
const root = new URL("/name-sync/", service.metadata.apply);
const wallet = await Wallet.fromEncryptedJson(
  await readFile(args.keystore, "utf8"),
  (await readFile(args["password-file"], "utf8")).replace(/\r?\n$/, ""),
);
const signer = privateKeyToAccount(wallet.privateKey as Hex);
const result = await fetch(new URL(signer.address, root), {
  redirect: "error",
  signal: AbortSignal.timeout(12000),
});
if (!result.ok)
  throw Error("No confirmed delegation is indexed for this account");
const edge = (await result.json()) as {
  name: string;
  account: string;
  parent: string;
};
if (
  !edge.name?.endsWith(".seed.heirloan.eth") ||
  edge.account !== signer.address ||
  !isAddress(edge.parent)
)
  throw Error("Invalid nested-name assignment");
if (!args.publish) {
  console.log(
    JSON.stringify({
      name: edge.name,
      account: edge.account,
      parent: edge.parent,
      action:
        "Rerun with --publish to sign and submit a 30-day ENSIP-28 consent",
    }),
  );
} else {
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 30 * 86400);
  const signature = await signer.signTypedData(
    consentData(edge.name, signer.address, expiry),
  );
  const receipt = await fetch(new URL("consent", root), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: edge.name,
      account: signer.address,
      expiresAt: String(expiry),
      signature,
    }),
  });
  if (receipt.status !== 202)
    throw Error(
      "Nested-name consent submission failed, HTTP " + receipt.status,
    );
  console.log(JSON.stringify(await receipt.json()));
}
