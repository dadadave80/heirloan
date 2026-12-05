import { Writer } from "protobufjs/minimal.js";
import Long from "long";
import {proto} from "@hiero-ledger/proto";
import {bytesToHex, hexToBytes, keccak256, type Hex} from "viem";
import type {PrivateKeyAccount} from "viem/accounts";

const mirror = "https://testnet.mirrornode.hedera.com/api/v1";
const nodes = [
  {number:3, origin:"https://testnet-node00-00-grpc.hedera.com"},
  {number:4, origin:"https://testnet-node01-00-grpc.hedera.com"},
] as const;

function numberOf(id:string) {
  if (!/^0\.0\.[1-9]\d{0,14}$/.test(id)) throw Error("Expected a Hedera testnet entity ID");
  return Long.fromString(id.slice(4));
}

export function compressedKey(operator: PrivateKeyAccount) {
  const key = operator.publicKey;
  if (key.length !== 132 || !key.startsWith("0x04")) throw Error("Expected a secp256k1 public key");
  return ("0x" + (parseInt(key.slice(-2),16) % 2 ? "03" : "02") + key.slice(4,68)) as Hex;
}

export type TopicAction = { type:"create"; memo:string } | { type:"submit"; topic:string; message:string; maxFeeTinybars?:number };
export type PreparedHcs = {
  id:string;
  method:"createTopic"|"submitMessage";
  transactions:string[];
  expires:number;
};

export async function prepareHcs(payer:string, operator:PrivateKeyAccount, action:TopicAction, now = Date.now()):Promise<PreparedHcs> {
  const accountNum = numberOf(payer);
  const start = now - 3000;
  const seconds = Math.floor(start / 1000);
  const nanos = (start % 1000) * 1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  const publicKey = hexToBytes(compressedKey(operator));
  const key = {ECDSASecp256k1: publicKey};
  if (action.type === "create" && new TextEncoder().encode(action.memo).length > 100) throw Error("Topic memo too long");
  if (action.type === "submit" && (!action.message || new TextEncoder().encode(action.message).length > 1024)) throw Error("Invalid HCS message size");
  const data = action.type === "create"
    ? {consensusCreateTopic:{memo:action.memo,adminKey:key,submitKey:key,autoRenewPeriod:{seconds:Long.fromNumber(7776000)},autoRenewAccount:{accountNum}}}
    : {consensusSubmitMessage:{topicID:{topicNum:numberOf(action.topic)},message:new TextEncoder().encode(action.message)}};
  const maxFee = action.type === "create" ? 200000000 : (action.maxFeeTinybars ?? 20000000);
  if (!Number.isSafeInteger(maxFee) || maxFee < 1 || (action.type==="submit" && maxFee>20000000)) throw Error("Invalid HCS transaction fee limit");
  const transactions = await Promise.all(nodes.map(async node => {
    const body = new proto.TransactionBody({
      transactionID:{accountID:{accountNum},transactionValidStart:{seconds:Long.fromNumber(seconds),nanos}},
      nodeAccountID:{accountNum:Long.fromNumber(node.number)},transactionFee:Long.fromNumber(maxFee),
      transactionValidDuration:{seconds:Long.fromNumber(120)},...data,
    });
    const bodyBytes=proto.TransactionBody.encode(body, new Writer()).finish();
    const signature=await operator.sign({hash:keccak256(bodyBytes)});
    const signedTransactionBytes=proto.SignedTransaction.encode({bodyBytes,sigMap:{
      sigPair:[{pubKeyPrefix:publicKey,ECDSASecp256k1:hexToBytes(signature.slice(0,130) as Hex)}],
    }}).finish();
    return Buffer.from(proto.Transaction.encode({signedTransactionBytes}).finish()).toString("base64");
  }));
  return {id:payer+"-"+seconds+"-"+String(nanos).padStart(9,"0"),method:action.type==="create"?"createTopic":"submitMessage",transactions,expires:seconds+120};
}

// Read back the signed body before relaying any recovered local journal entry.
export function verifyPreparedSubmit(prepared:PreparedHcs,payer:string,topic:string,message:string,fee:number){
 if(prepared.method!=="submitMessage"||prepared.transactions.length!==nodes.length)throw Error("Unexpected saved HCS request");
 for(const [index,wire] of prepared.transactions.entries()){
  const tx=proto.Transaction.decode(Buffer.from(wire,"base64"));
  const signed=proto.SignedTransaction.decode(tx.signedTransactionBytes!);
  const body=proto.TransactionBody.decode(signed.bodyBytes!);
  const account=body.transactionID?.accountID, start=body.transactionID?.transactionValidStart;
  const actualPayer=account&&[account.shardNum,account.realmNum,account.accountNum].map(n=>n?.toString()??"0").join(".");
  const tid=body.consensusSubmitMessage?.topicID;
  const actualTopic=tid&&[tid.shardNum,tid.realmNum,tid.topicNum].map(n=>n?.toString()??"0").join(".");
  if(!start||actualPayer!==payer||actualTopic!==topic||prepared.id!==payer+"-"+start.seconds+"-"+String(start.nanos).padStart(9,"0")||
    body.nodeAccountID?.accountNum?.toString()!==String(nodes[index]!.number)||
    body.transactionFee?.toString()!==String(fee)||Buffer.from(body.consensusSubmitMessage?.message??[]).toString("utf8")!==message)
    throw Error("Saved HCS body differs from the verified submission");
 }
}
export async function hcsReceipt(id:string) {
  if (!/^0\.0\.[1-9]\d*-\d+-\d{9}$/.test(id)) throw Error("Invalid transaction ID");
  const response=await fetch(mirror+"/transactions/"+id,{signal:AbortSignal.timeout(10000)});
  if (response.status === 404) return null;
  if (!response.ok) throw Error("Mirror receipt lookup failed: "+response.status);
  const data: {transactions:{transaction_id:string;result:string;consensus_timestamp:string;charged_tx_fee:number;entity_id:string|null}[]} = await response.json();
  const record = data.transactions.find(t=>t.transaction_id===id && t.result!=="DUPLICATE_TRANSACTION");
  if (!record) return null;
  if (record.result!=="SUCCESS") throw Error("Hedera transaction "+id+" ended with "+record.result);
  return record;
}

export async function broadcastHcs(prepared:PreparedHcs) {
  // A retry carries the original transaction ID. Only a definitive busy-node response selects a different node.
  if (Math.floor(Date.now()/1000) >= prepared.expires) throw Error("HCS transaction expired; reconcile "+prepared.id);
  for (const [index,node] of nodes.entries()) {
    const tx = Buffer.from(prepared.transactions[index]!, "base64");
    const frame = new Uint8Array(5+tx.length);
    new DataView(frame.buffer).setUint32(1,tx.length);
    frame.set(tx,5);
    const response=await fetch(node.origin+"/proto.ConsensusService/"+prepared.method,{
      method:"POST",body:frame,headers:{"content-type":"application/grpc-web+proto","x-grpc-web":"1"},
      signal:AbortSignal.timeout(12000),
    });
    if (!response.ok) throw Error("HCS transport returned "+response.status+"; reconcile "+prepared.id);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length<5 || bytes[0]!==0) throw Error("HCS transport returned no data frame; reconcile "+prepared.id);
    const size = new DataView(bytes.buffer).getUint32(1);
    if (bytes.length<5+size) throw Error("Truncated HCS response");
    const code = proto.TransactionResponse.decode(bytes.slice(5,5+size)).nodeTransactionPrecheckCode;
    if (code===proto.ResponseCodeEnum.OK || code===proto.ResponseCodeEnum.DUPLICATE_TRANSACTION) return;
    if (code!==proto.ResponseCodeEnum.BUSY) throw Error("HCS precheck "+proto.ResponseCodeEnum[code]+" for "+prepared.id);
  }
  throw Error("Hedera nodes are busy");
}

export async function verifyTopic(topic:string, operator:PrivateKeyAccount) {
  numberOf(topic);
  const r=await fetch(mirror+"/topics/"+topic,{signal:AbortSignal.timeout(10000)});
  if (!r.ok) throw Error("Cannot verify HCS topic");
  const info:{deleted:boolean;submit_key:{_type:string;key:string}|null} = await r.json();
  if (info.deleted!==false || info.submit_key?._type!=="ECDSA_SECP256K1" ||
      bytesToHex(hexToBytes(("0x"+info.submit_key.key) as Hex)).toLowerCase()!==compressedKey(operator).toLowerCase())
    throw Error("HCS submit authority mismatch");
}

export async function verifyMessage(topic: string, timestamp: string, message: string) {
  numberOf(topic);
  if (!/^\d+\.\d{9}$/.test(timestamp)) throw Error("Invalid consensus timestamp");
  const response = await fetch(mirror + "/topics/messages/" + timestamp, {signal: AbortSignal.timeout(10000)});
  if (!response.ok) throw Error("HCS message lookup returned " + response.status);
  const row: {topic_id: string; consensus_timestamp: string; sequence_number: number; message: string} = await response.json();
  if (row.topic_id !== topic || row.consensus_timestamp !== timestamp ||
      row.message !== Buffer.from(message).toString("base64") || !Number.isSafeInteger(row.sequence_number) || row.sequence_number < 1)
    throw Error("Mirror message differs from submitted journal entry");
  return row.sequence_number;
}
