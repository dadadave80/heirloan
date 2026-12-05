// Run from the Heirloan checkout containing the in-house applicant keystore.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Wallet } from "ethers";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { bytesToHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { applicationId, parseApplication, sponsorship, type Application } from "../agent/src/intake/application";
import { network, signTransfer, usdc } from "../agent/src/intake/native";
import { paymentHeader, reconcile, unwrap } from "../agent/src/intake/payments";
import { deployment } from "../web/generated/heirloan";

const url = new URL(process.argv[2] ?? "");
if (url.href !== "https://agent.heirloan.workers.dev/apply")
  throw Error("Expected the public Heirloan workers.dev /apply endpoint");
if (!deployment || deployment.chainId !== 296) throw Error("Missing testnet Diamond");
const sponsor = "0x27948195325941D2Cb528c075338335EdF02c79C";
const config = {sponsor, diamond:deployment.diamond} as const;
const base = new URL(".env-s4-buyer/", "file://" + process.cwd() + "/");
const wallet = await Wallet.fromEncryptedJson(await readFile(new URL("buyer.json",base),"utf8"),await readFile(new URL("password",base),"utf8"));
if (wallet.address !== "0x81529584971717651fF63780c13287a8dC49873a") throw Error("Unexpected in-house applicant");
const account = privateKeyToAccount(wallet.privateKey as Hex);
const dir = new URL("../.env-paid-application/",base);
await mkdir(dir,{mode:0o700,recursive:true});
const afile = new URL("application.json",dir);
if (!await Bun.file(afile).exists()) {
  const fields = {name:"applicant.seed.heirloan.eth",account:account.address,principal:10_000,termSeconds:7200,
    expiry:Math.floor(Date.now()/1000)+14400,nonce:bytesToHex(crypto.getRandomValues(new Uint8Array(32)))};
  const id = applicationId(fields,config);
  const consent = await account.signTypedData(sponsorship(account.address,id,fields.expiry,config));
  await writeFile(afile,JSON.stringify({...fields,id,consent}),{mode:0o600,flag:"wx"});
}
const app: Application = await parseApplication(await Bun.file(afile).json(), config);
const post = (proof?:string) => fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),
  headers:{"content-type":"application/json",...(proof?{"payment-signature":proof}:{})},body:JSON.stringify(app)});
const quoteResponse = await post();
if (quoteResponse.status === 402) {
  const quoted = decodePaymentRequiredHeader(quoteResponse.headers.get("payment-required") ?? "");
  const info = await quoteResponse.json() as {memo:string};
  const term = quoted.accepts[0];
  if (quoted.accepts.length !== 1 || quoted.x402Version !== 2 || quoted.resource.url !== url.origin+"/applications/"+app.id ||
      term?.scheme !== "exact" || term.asset !== usdc || term.network !== network || term.amount !== "1000" ||
      term.payTo !== "0.0.11736783" || term.extra.feePayer !== "0.0.7162784" ||
      term.extra.assetTransferMethod !== "cryptoTransfer" || info.memo !== "heirloan:apply:"+app.id)
    throw Error("Unexpected public testnet application quote");
  if (!process.argv.includes("--pay-testnet")) {
    console.log(JSON.stringify({applicationId:app.id,status:402,fee:"0.001000 test USDC"}));
  } else {
    let file = new URL("proof.json",dir);
    for (let attempt = 1; await Bun.file(file).exists(); attempt++) {
      const previous = unwrap(await Bun.file(file).json(),quoted,"0.0.11736454",info.memo);
      const result = await reconcile(previous.id,previous.native,previous.expires);
      if (result.status === "confirmed") throw Error("Payment already settled: "+result.transactionId);
      if (result.status !== "failed") break;
      file = new URL("proof-"+attempt+".json",dir);
    }
    if (!await Bun.file(file).exists()) {
      const start = Date.now()-2000;
      const nanos = start%1000*1e6 + crypto.getRandomValues(new Uint32Array(1))[0]!%1e6;
      const id = "0.0.7162784@"+Math.floor(start/1000)+"."+String(nanos).padStart(9,"0");
      const wire = await signTransfer({payer:"0.0.11736454",seller:term.payTo,feePayer:term.extra.feePayer,
        amount:1000,memo:info.memo},account,["0.0.3","0.0.4","0.0.5"],id);
      const proof = paymentHeader(quoted,wire);
      unwrap(proof,quoted,"0.0.11736454",info.memo);
      await writeFile(file,JSON.stringify(proof),{mode:0o600,flag:"wx"});
    }
    const receipt = await post(await Bun.file(file).json());
    if (![200,202].includes(receipt.status)) throw Error("Application returned HTTP "+receipt.status+"; reconcile the saved proof");
    console.log(JSON.stringify(await receipt.json()));
  }
} else if ([200,202].includes(quoteResponse.status)) console.log(JSON.stringify(await quoteResponse.json()));
else throw Error("Application returned HTTP "+quoteResponse.status);
