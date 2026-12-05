// Testnet payer. Keys and resumable requests stay in the operator’s local files.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import {
  discoverService,
  numericAccount,
  seedName,
} from "../agent/src/identity/service";
import { readAgentIdentity } from "../agent/src/identity/live";
import { Wallet } from "ethers";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { bytesToHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  applicationId,
  parseApplication,
  sponsorship,
  type Application,
} from "../agent/src/intake/application";
import { network, signTransfer, usdc } from "../agent/src/intake/native";
import { paymentHeader, reconcile, unwrap } from "../agent/src/intake/payments";
import { deployment } from "../web/generated/heirloan";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    applicant: { type: "string" },
    keystore: { type: "string" },
    "password-file": { type: "string" },
    "state-dir": { type: "string" },
    principal: { type: "string" },
    "pay-testnet": { type: "boolean" },
  },
});
const selector = positionals[0] ?? seedName;
if (
  positionals.length > 1 ||
  ![seedName, "https://agent.heirloan.workers.dev/apply"].includes(selector)
)
  throw Error("Expected the project’s seed ENS name");
const service = await discoverService(seedName);
const url = new URL(service.metadata.apply);
if (!deployment || deployment.chainId !== 296)
  throw Error("Missing testnet Diamond");
const config = {
  diamond: deployment.diamond,
  sponsor: service.identity.account,
};
const external = !!values.applicant;
if (
  external &&
  (!values.keystore || !values["password-file"] || !values["state-dir"])
)
  throw Error(
    "Supply the applicant keystore, password file and private request directory",
  );
const applicant = await readAgentIdentity(
  values.applicant ?? "applicant.seed.heirloan.eth",
);
const payer = await numericAccount(applicant.account);
const keyFile = values.keystore ?? ".env-s4-buyer/buyer.json";
const passwordFile = values["password-file"] ?? ".env-s4-buyer/password";
const wallet = await Wallet.fromEncryptedJson(
  await readFile(keyFile, "utf8"),
  (await readFile(passwordFile, "utf8")).replace(/\r?\n$/, ""),
);
if (wallet.address !== applicant.account)
  throw Error("Keystore differs from the signed ENS operating account");
const account = privateKeyToAccount(wallet.privateKey as Hex);
const dir = resolve(values["state-dir"] ?? ".env-paid-application");
await mkdir(dir, { mode: 0o700, recursive: true });
const afile = join(dir, "application.json");
const principal = Number(values.principal ?? 10000);
if (!Number.isSafeInteger(principal) || principal < 1 || principal > 100000)
  throw Error("Principal must be 1–100000 test USDC base units");
if (!(await Bun.file(afile).exists())) {
  const fields = {
    name: applicant.name,
    account: account.address,
    principal,
    termSeconds: 7200,
    expiry: Math.floor(Date.now() / 1000) + 14400,
    nonce: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
  };
  const id = applicationId(fields, config);
  const consent = await account.signTypedData(
    sponsorship(account.address, id, fields.expiry, config),
  );
  await writeFile(afile, JSON.stringify({ ...fields, id, consent }), {
    mode: 0o600,
    flag: "wx",
  });
}
const app: Application = await parseApplication(
  await Bun.file(afile).json(),
  config,
);
if (
  app.account !== account.address ||
  app.name !== applicant.name ||
  app.principal !== principal
)
  throw Error("Saved request differs from applicant or amount");
const post = (proof?: string) =>
  fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      "content-type": "application/json",
      ...(proof ? { "payment-signature": proof } : {}),
    },
    body: JSON.stringify(app),
  });
const quoteResponse = await post();
if (quoteResponse.status === 402) {
  const quoted = decodePaymentRequiredHeader(
    quoteResponse.headers.get("payment-required") ?? "",
  );
  const info = (await quoteResponse.json()) as { memo: string };
  const term = quoted.accepts[0];
  if (
    quoted.accepts.length !== 1 ||
    quoted.x402Version !== 2 ||
    quoted.resource.url !== url.origin + "/applications/" + app.id ||
    term?.scheme !== "exact" ||
    term.asset !== usdc ||
    term.network !== network ||
    term.amount !== service.metadata.amount ||
    term.payTo !== service.metadata.payTo ||
    term.extra.feePayer !== "0.0.7162784" ||
    term.extra.assetTransferMethod !== "cryptoTransfer" ||
    info.memo !== "heirloan:apply:" + app.id
  )
    throw Error("Unexpected public testnet application quote");
  if (!values["pay-testnet"]) {
    console.log(
      JSON.stringify({
        applicationId: app.id,
        status: 402,
        fee: "0.001000 test USDC",
      }),
    );
  } else {
    let file = join(dir, "proof.json");
    for (let attempt = 1; await Bun.file(file).exists(); attempt++) {
      const previous = unwrap(
        await Bun.file(file).json(),
        quoted,
        payer,
        info.memo,
      );
      const result = await reconcile(
        previous.id,
        previous.native,
        previous.expires,
      );
      if (result.status === "confirmed")
        throw Error("Payment already settled: " + result.transactionId);
      if (result.status !== "failed") break;
      file = join(dir, "proof-" + attempt + ".json");
    }
    if (!(await Bun.file(file).exists())) {
      const start = Date.now() - 2000;
      const nanos =
        (start % 1000) * 1e6 +
        (crypto.getRandomValues(new Uint32Array(1))[0]! % 1e6);
      const id =
        "0.0.7162784@" +
        Math.floor(start / 1000) +
        "." +
        String(nanos).padStart(9, "0");
      const wire = await signTransfer(
        {
          payer,
          seller: term.payTo,
          feePayer: term.extra.feePayer,
          amount: Number(service.metadata.amount),
          memo: info.memo,
        },
        account,
        ["0.0.3", "0.0.4", "0.0.5"],
        id,
      );
      const proof = paymentHeader(quoted, wire);
      unwrap(proof, quoted, payer, info.memo);
      await writeFile(file, JSON.stringify(proof), { mode: 0o600, flag: "wx" });
    }
    const proof = await Bun.file(file).json();
    unwrap(proof, quoted, payer, info.memo);
    const receipt = await post(proof);
    if (![200, 202].includes(receipt.status))
      throw Error(
        "Application returned HTTP " +
          receipt.status +
          "; reconcile the saved proof",
      );
    console.log(JSON.stringify(await receipt.json()));
  }
} else if ([200, 202].includes(quoteResponse.status))
  console.log(JSON.stringify(await quoteResponse.json()));
else throw Error("Application returned HTTP " + quoteResponse.status);
