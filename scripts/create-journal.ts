// Run from the project root. Persist the prepared transaction before the first submission.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Wallet } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import { type Hex } from "viem";
import { broadcastHcs, hcsReceipt, prepareHcs, verifyTopic, type PreparedHcs } from "../agent/src/hcs";

const payer = "0.0.11736783";
const address = "0x27948195325941D2Cb528c075338335EdF02c79C";
const base = new URL("../.env-underwriter/",import.meta.url);
const dir = new URL("../.env-hcs/",import.meta.url);
const record = new URL("create.json",dir);
const wallet = await Wallet.fromEncryptedJson(await readFile(new URL("wallet.json",base),"utf8"),await readFile(new URL("password",base),"utf8"));
if(wallet.address!==address || process.argv.at(-1)!=="--testnet") throw Error("Expected the project seed and --testnet");
const operator=privateKeyToAccount(wallet.privateKey as Hex);
await mkdir(dir,{recursive:true,mode:0o700});
if(!await Bun.file(record).exists()) {
  const prepared=await prepareHcs(payer,operator,{type:"create",memo:"Heirloan underwriter decisions and books · Hedera testnet"});
  await writeFile(record,JSON.stringify(prepared),{mode:0o600,flag:"wx"});
}
const prepared:PreparedHcs=JSON.parse(await readFile(record,"utf8"));
let receipt=await hcsReceipt(prepared.id);
if(!receipt) {
  await broadcastHcs(prepared);
  for(let i=0; i<30 && !receipt; ++i) {
    await Bun.sleep(2000);
    receipt=await hcsReceipt(prepared.id);
  }
}
if(!receipt?.entity_id) throw Error("HCS creation awaiting Mirror confirmation for "+prepared.id);
await verifyTopic(receipt.entity_id,operator);
console.log(JSON.stringify({topic:receipt.entity_id,payer,transactionId:prepared.id,timestamp:receipt.consensus_timestamp,feeTinybars:receipt.charged_tx_fee}));
