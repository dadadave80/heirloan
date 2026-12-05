// Re-running reconciles the original submission against the public testnet journal.
import { readFile, writeFile } from "node:fs/promises";
import { Wallet } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { broadcastHcs, hcsReceipt, prepareHcs, verifyMessage, verifyTopic, type PreparedHcs } from "../agent/src/hcs";
import { firstLoanBooks, verifyFirstLoanMirror } from "./first-loan-books";
import { messagesFor, type JournalRecord } from "../agent/src/journal";

const topic = "0.0.11737491";
const repayment = "1796431524.412570747";
const outcome: JournalRecord = {
  v: 1, type: "outcome", id: "hedera-296:11737004:loan-1:repaid", loanId: "1",
  body: {diamond: "0.0.11737004", state: "repaid", principalBaseUnits: "10000", interestBaseUnits: "1000",
    earnedCreditBaseUnits: "400", cashClaimsBaseUnits: "600", token: "0.0.429274", affiliation: "in-house",
    settlementReceipt: repayment},
};
if (process.argv.at(-1) !== "--testnet") throw Error("Expected one testnet outcome");
const seed = new URL("../.env-underwriter/", import.meta.url);
const wallet = await Wallet.fromEncryptedJson(await readFile(new URL("wallet.json",seed),"utf8"), await readFile(new URL("password",seed),"utf8"));
if (wallet.address !== "0x27948195325941D2Cb528c075338335EdF02c79C") throw Error("Unexpected seed");
const signer = privateKeyToAccount(wallet.privateKey as Hex);
await verifyTopic(topic, signer);
const books = process.argv.includes("--books");
if (books) await verifyFirstLoanMirror();
async function publish(record: JournalRecord) {
  const messages = await messagesFor(record);
  if (messages.length !== 1) throw Error("Expected one replay message");
  const file = new URL("../.env-hcs/" + (record.type === "outcome" ? "first-outcome" : encodeURIComponent(record.id)) + ".json", import.meta.url);
  if (!await Bun.file(file).exists()) {
    const prepared = await prepareHcs("0.0.11736783", signer, {type:"submit", topic, message:messages[0]!});
    await writeFile(file, JSON.stringify(prepared), {mode:0o600, flag:"wx"});
  }
  const prepared: PreparedHcs = JSON.parse(await readFile(file,"utf8"));
  let receipt = await hcsReceipt(prepared.id);
  if (!receipt) {
    await broadcastHcs(prepared);
    for (let i=0; i<30 && !receipt; i++) {
      await Bun.sleep(2000);
      receipt = await hcsReceipt(prepared.id);
    }
  }
  if (!receipt) throw Error("Awaiting Mirror receipt for " + prepared.id);
  const sequence = await verifyMessage(topic, receipt.consensus_timestamp, messages[0]!);
  return {topic, sequence, id:prepared.id, timestamp:receipt.consensus_timestamp, feeTinybars:receipt.charged_tx_fee};
}
for (const record of books ? firstLoanBooks : [outcome]) {
  console.log(JSON.stringify(await publish(record)));
}
