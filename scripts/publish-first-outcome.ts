// Re-running reconciles the original submission against the public testnet journal.
import { readFile, writeFile } from "node:fs/promises";
import { Wallet } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import { encodeFunctionData, type Hex } from "viem";
import { heirloanAbi, deployment } from "../web/generated/heirloan";
import { broadcastHcs, hcsReceipt, prepareHcs, verifyMessage, verifyTopic, type PreparedHcs } from "../agent/src/hcs";
import { firstLoanBooks, verifyFirstLoanMirror } from "./first-loan-books";
import historic from "../agent/data/first-loan-books.json";
import { book } from "../agent/src/books";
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
async function callbackFee() {
  const timestamp = "1796438725.027004208";
  const id = "0.0.7314364-1796431514-002569833";
  const response = await fetch(
    "https://testnet.mirrornode.hedera.com/api/v1/transactions/" +
      id +
      "?scheduled=true",
    { redirect: "error", signal: AbortSignal.timeout(12000) },
  );
  if (!response.ok) throw Error("Scheduled receipt unavailable");
  const data: {
    transactions: {
      transaction_id: string;
      consensus_timestamp: string;
      entity_id: string;
      scheduled: boolean;
      result: string;
      nonce: number;
      charged_tx_fee: number;
      transaction_hash: string;
      transfers: { account: string; amount: number }[];
    }[];
  } = await response.json();
  const row = data.transactions.find(
    (t) => t.consensus_timestamp === timestamp,
  );
  const payer = historic.accounts.payer;
  if (
    !firstLoanBooks.some(
      (l) =>
        l.loanId === "1" &&
        l.body.kind === "reserve" &&
        l.body.seller === payer &&
        l.body.payer === historic.accounts.vault &&
        l.body.amount === 300000000,
    )
  )
    throw Error("Unverified original execution reserve");
  if (
    !row ||
    row.transaction_id !== id ||
    row.entity_id !== "0.0.11737004" ||
    row.result !== "SUCCESS" ||
    row.scheduled !== true ||
    row.nonce !== 54 ||
    row.charged_tx_fee !== 6229140 ||
    row.transaction_hash !==
      "llAHAssILcFlkQs8zoFz9EqPBPFar3EZ1KqZJANrWv0Mg3KGHIQyHZnjjm/eQZgx" ||
    row.transfers
      .filter((t) => t.account === payer)
      .reduce((n, t) => n + t.amount, 0) !== -row.charged_tx_fee
  )
    throw Error("Loan 1 scheduled fee proof mismatch");
  return book(
    "network",
    {
      transactionId: id,
      timestamp,
      nonce: row.nonce,
      scheduled: true,
      payer,
      seller: "network",
      amount: row.charged_tx_fee,
      counterparty: "in-house",
    },
    { loanId: "1" },
  );
}
async function reserveReturnBooks() {
  const seedAccount = historic.accounts.seed,
    payer = historic.accounts.payer,
    owner = "0.0.10499114";
  const receipts = [
    {
      id: "0.0.7314364-1796450540-102038073",
      ts: "1796450547.067848956",
      fee: 12847610,
      caller: owner,
      target: deployment!.diamond,
      calldata: encodeFunctionData({
        abi: heirloanAbi,
        functionName: "confirmTerminalReceipt",
        args: [
          1n,
          "0x3190dc386c0d00c047b3b9cb4357615ef72e3737096e6a125d777573d9f9e334",
        ],
      }),
      debits: { [owner]: -12847610 },
    },
    {
      id: "0.0.7314364-1796450588-483984187",
      ts: "1796450594.417858104",
      fee: 6217940,
      caller: seedAccount,
      target: "0xBC0045ffA944841A75844dF22c81Ee54eDF33C0c",
      calldata: encodeFunctionData({
        abi: [
          {
            type: "function",
            name: "withdrawRefund",
            stateMutability: "nonpayable",
            inputs: [{ name: "receiver", type: "address" }],
            outputs: [],
          },
        ],
        functionName: "withdrawRefund",
        args: ["0x27948195325941D2Cb528c075338335EdF02c79C"],
      }),
      debits: { [payer]: -293770860, [seedAccount]: 287552920 },
    },
  ] as const;
  for (const r of receipts) {
    const execution = await fetch(
      "https://testnet.mirrornode.hedera.com/api/v1/contracts/results/" + r.id,
      { redirect: "error", signal: AbortSignal.timeout(12000) },
    );
    if (!execution.ok) throw Error("Contract execution unavailable");
    const call: {
      timestamp: string;
      result: string;
      from: string;
      to: string;
      function_parameters: string;
    } = await execution.json();
    const nativeCaller =
      "0x" + BigInt(r.caller.split(".")[2]!).toString(16).padStart(40, "0");
    if (
      call.timestamp !== r.ts ||
      call.result !== "SUCCESS" ||
      call.from.toLowerCase() !== nativeCaller ||
      call.to.toLowerCase() !== r.target.toLowerCase() ||
      call.function_parameters.toLowerCase() !== r.calldata.toLowerCase()
    )
      throw Error(
        "Reserve call does not match its authorized sender, target and calldata",
      );
    const response = await fetch(
      "https://testnet.mirrornode.hedera.com/api/v1/transactions/" + r.id,
      { redirect: "error", signal: AbortSignal.timeout(12000) },
    );
    if (!response.ok) throw Error("Native loan receipt unavailable");
    const data: {
      transactions: {
        transaction_id: string;
        consensus_timestamp: string;
        entity_id: string;
        nonce: number;
        scheduled: boolean;
        result: string;
        charged_tx_fee: number;
        transfers: { account: string; amount: number }[];
      }[];
    } = await response.json();
    const row = data.transactions.find((t) => t.consensus_timestamp === r.ts);
    if (
      !row ||
      row.transaction_id !== r.id ||
      row.nonce !== 0 ||
      row.scheduled !== false ||
      row.result !== "SUCCESS" ||
      row.charged_tx_fee !== r.fee ||
      Object.entries(r.debits).some(
        ([account, amount]) =>
          row.transfers
            .filter((t) => t.account === account)
            .reduce((s, t) => s + t.amount, 0) !== amount,
      )
    )
      throw Error("Loan reserve transfers differ from the confirmed receipt");
  }
  const [admin, withdrawal] = receipts;
  const link = { loanId: "1" },
    counterparty = "in-house" as const;
  const transfer = {
    timestamp: withdrawal.ts,
    transactionId: withdrawal.id,
    counterparty,
    receiptLineCount: 2,
  };
  return [
    book(
      "network",
      {
        timestamp: admin.ts,
        transactionId: admin.id,
        payer: owner,
        seller: "network",
        amount: admin.fee,
        counterparty,
      },
      link,
    ),
    book(
      "reserve",
      { ...transfer, payer, seller: seedAccount, amount: 293770860 },
      link,
    ),
    book(
      "network",
      {
        ...transfer,
        payer: seedAccount,
        seller: "network",
        amount: withdrawal.fee,
      },
      link,
    ),
  ];
}
const records = process.argv.includes("--reserve-return")
  ? await reserveReturnBooks()
  : process.argv.includes("--scheduled-fee")
    ? [await callbackFee()]
    : books
      ? firstLoanBooks
      : [outcome];
for (const record of records) {
  console.log(JSON.stringify(await publish(record)));
}
