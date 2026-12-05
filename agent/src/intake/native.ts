import { Writer, util } from "protobufjs/minimal.js";
import Long from "long";
import { proto } from "@hiero-ledger/proto";
import { bytesToHex, hexToBytes, keccak256, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { demand, nativeAccount } from "./application";

export const usdc = "0.0.429274";
export const network = "hedera:testnet";
export type TransferTerms = {
  payer: string;
  seller: string;
  feePayer: string;
  amount: number;
  memo: string;
};
const nativeId = /^(0\.0\.[1-9]\d{0,17})@(\d{1,11})\.(\d{9})$/;
const idOf = (a: proto.IAccountID | null | undefined) =>
  a && a.accountNum != null && a.alias == null
    ? [
        String(a.shardNum ?? 0),
        String(a.realmNum ?? 0),
        String(a.accountNum),
      ].join(".")
    : "";
export const mirrorId = (id: string) =>
  id.replace("@", "-").replace(/\.(\d{9})$/, "-$1");
export function validateTerms(t: TransferTerms) {
  demand(
    [t.payer, t.seller, t.feePayer].every((a) => nativeAccount.test(a)) &&
      new Set([t.payer, t.seller, t.feePayer]).size === 3,
    "Invalid native payment accounts",
  );
  demand(
    Number.isSafeInteger(t.amount) &&
      t.amount > 0 &&
      t.memo.length > 0 &&
      new TextEncoder().encode(t.memo).length <= 100,
    "Invalid payment amount or memo",
  );
}

export function inspectTransfer(transaction: string, t: TransferTerms) {
  validateTerms(t);
  demand(
    typeof transaction === "string" &&
      transaction.length <= 48000 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(transaction),
    "Invalid native proof",
  );
  const bytes = Buffer.from(transaction, "base64");
  demand(
    bytes.toString("base64") === transaction,
    "Noncanonical proof encoding",
  );
  const list = proto.TransactionList.decode(bytes).transactionList;
  demand(
    list.length >= 1 && list.length <= 32,
    "Expected a signed Hedera transaction list",
  );
  let id = "",
    expires = 0;
  for (const envelope of list) {
    demand(
      envelope.signedTransactionBytes?.length &&
        !envelope.bodyBytes?.length &&
        !envelope.body,
      "Expected signed transaction bytes",
    );
    const signed = proto.SignedTransaction.decode(
      envelope.signedTransactionBytes,
    );
    demand(
      signed.sigMap?.sigPair?.length && signed.bodyBytes.length,
      "Missing native signature",
    );
    const b = proto.TransactionBody.decode(signed.bodyBytes);
    demand(
      Buffer.from(proto.TransactionBody.encode(b, new Writer()).finish()).equals(
        Buffer.from(signed.bodyBytes),
      ),
      "Unexpected native wire encoding",
    );
    const tx = b.transactionID,
      time = tx?.transactionValidStart;
    demand(
      b.data === "cryptoTransfer" &&
        b.memo === t.memo &&
        idOf(tx?.accountID) === t.feePayer &&
        time &&
        !tx?.scheduled &&
        !tx?.nonce &&
        !b.batchKey &&
        !b.maxCustomFees?.length &&
        b.transactionValidDuration?.seconds?.toString() === "120",
      "Unexpected native payment body",
    );
    const seconds = Number(time.seconds),
      nanos = time.nanos ?? 0;
    demand(
      Number.isSafeInteger(seconds) && seconds > 0 && nanos >= 0 && nanos < 1e9,
      "Invalid native start time",
    );
    const candidate =
      t.feePayer + "@" + seconds + "." + String(nanos).padStart(9, "0");
    demand(
      nativeId.test(candidate) && (!id || id === candidate),
      "Inconsistent transaction IDs",
    );
    id = candidate;
    expires = seconds + 120;
    const list = b.cryptoTransfer?.tokenTransfers;
    demand(
      !b.cryptoTransfer?.transfers?.accountAmounts?.length &&
        list?.length === 1,
      "Unexpected payment assets",
    );
    const token = list[0]!;
    demand(
      token.token?.tokenNum?.toString() === "429274" &&
        Number(token.token.shardNum ?? 0) === 0 &&
        Number(token.token.realmNum ?? 0) === 0 &&
        !token.nftTransfers?.length &&
        token.transfers?.length === 2,
      "Unexpected token transfer",
    );
    const changes = token.transfers;
    demand(
      changes.every((a) => !a.isApproval) &&
        changes.some(
          (a) =>
            idOf(a.accountID) === t.payer &&
            String(a.amount) === String(-t.amount),
        ) &&
        changes.some(
          (a) =>
            idOf(a.accountID) === t.seller &&
            String(a.amount) === String(t.amount),
        ),
      "Unexpected payer, payee or amount",
    );
  }
  return { id, expires };
}

export async function signTransfer(
  t: TransferTerms,
  key: PrivateKeyAccount,
  nodes: string[],
  id: string,
) {
  validateTerms(t);
  const match = nativeId.exec(id);
  demand(
    match &&
      match[1] === t.feePayer &&
      nodes.length > 0 &&
      nodes.length <= 32 &&
      nodes.every((x) => nativeAccount.test(x)),
    "Invalid native transaction ID or nodes",
  );
  const account = (id: string) => ({
    accountNum: Long.fromString(id.split(".")[2]!),
  });
  const transactionList = [];
  const paymentAccounts = [
    { accountID: account(t.payer), amount: Long.fromNumber(-t.amount) },
    { accountID: account(t.seller), amount: Long.fromNumber(t.amount) },
  ].sort((a, b) =>
    a.accountID.accountNum.lt(b.accountID.accountNum) ? -1 : 1,
  );
  const uncompressed = key.publicKey;
  const compressed = ("0x" +
    (BigInt("0x" + uncompressed.slice(-64)) % 2n === 0n ? "02" : "03") +
    uncompressed.slice(4, 68)) as Hex;
  for (const node of nodes) {
    const b = new proto.TransactionBody({
      transactionID: {
        accountID: account(t.feePayer),
        transactionValidStart: {
          seconds: Long.fromString(match[2]!),
          nanos: Number(match[3]),
        },
      },
      nodeAccountID: account(node),
      transactionFee: Long.fromNumber(200000000),
      transactionValidDuration: { seconds: Long.fromNumber(120) },
      memo: t.memo,
      cryptoTransfer: {
        tokenTransfers: [
          {
            token: { tokenNum: Long.fromNumber(429274) },
            transfers: paymentAccounts,
          },
        ],
      },
    });
    const bodyBytes = proto.TransactionBody.encode(b, new Writer()).finish();
    const signature = await key.sign({ hash: keccak256(bodyBytes) });
    const sigPair = [
      {
        pubKeyPrefix: hexToBytes(compressed),
        ECDSASecp256k1: hexToBytes(signature.slice(0, 130) as Hex),
      },
    ];
    const signedTransactionBytes = proto.SignedTransaction.encode({
      bodyBytes,
      sigMap: { sigPair },
    }).finish();
    transactionList.push({ signedTransactionBytes });
  }
  const wire = proto.TransactionList.encode({ transactionList }).finish();
  return util.base64.encode(wire, 0, wire.length);
}
