import {expect, test} from "bun:test";
import {messagesFor, readRecord} from "../src/journal";

test("small decisions and chunked UTF-8 entries retain the same content", async () => {
  for (const reason of ["Insufficient unused capacity", "Δ".repeat(1300)]) {
    const record = {v:1 as const, type:"decision" as const, id:"app-2:decision", body:{reason, principal:"10000"}};
    const messages = await messagesFor(record);
    expect(messages.every(m => new TextEncoder().encode(m).length <= 1024)).toBe(true);
    expect(await readRecord(messages)).toEqual(record);
    if (messages.length > 1) {
      await expect(readRecord(messages.slice(1))).rejects.toThrow();
      await expect(readRecord([messages[0]!, ...messages])).rejects.toThrow();
    }
  }
});

import {proto} from "@hiero-ledger/proto";
import {privateKeyToAccount,generatePrivateKey} from "viem/accounts";
import {prepareHcs,verifyPreparedSubmit} from "../src/hcs";

test("native HCS envelopes bind the signer, topic and message to the same transaction ID on each testnet node",async()=>{
  const operator=privateKeyToAccount(generatePrivateKey());
  const result=await prepareHcs("0.0.123",operator,{type:"submit",topic:"0.0.45",message:"sample"});
  for (const [i,tx] of result.transactions.entries()) {
    const raw=proto.Transaction.decode(Buffer.from(tx,"base64"));
    const signed=proto.SignedTransaction.decode(raw.signedTransactionBytes);
    const body=proto.TransactionBody.decode(signed.bodyBytes);
    expect(body.nodeAccountID?.accountNum?.toString()).toBe(String(3+i));
    expect(body.transactionID?.accountID?.accountNum?.toString()).toBe("123");
    expect(body.consensusSubmitMessage?.topicID?.topicNum?.toString()).toBe("45");
    expect(new TextDecoder().decode(body.consensusSubmitMessage!.message!)).toBe("sample");
    expect(signed.sigMap?.sigPair?.[0]?.ECDSASecp256k1?.length).toBe(64);
  }
});

test("a bounded HCS publishing fee is encoded in every node body",async()=>{
 const signer=privateKeyToAccount(generatePrivateKey());
 const action={type:"submit" as const,topic:"0.0.45",message:"partial stage-four expense",maxFeeTinybars:1500000};
 const p=await prepareHcs("0.0.123",signer,action);
 expect(()=>verifyPreparedSubmit(p,"0.0.123","0.0.45",action.message,1500000)).not.toThrow();
 expect(()=>verifyPreparedSubmit(p,"0.0.123","0.0.45",action.message,1499999)).toThrow();
 expect(()=>verifyPreparedSubmit(p,"0.0.124","0.0.45",action.message,1500000)).toThrow();
 expect(()=>verifyPreparedSubmit(p,"0.0.123","0.0.46",action.message,1500000)).toThrow();
 expect(()=>verifyPreparedSubmit(p,"0.0.123","0.0.45","different",1500000)).toThrow();
 for(const wire of p.transactions){
 const outer=proto.Transaction.decode(Buffer.from(wire,"base64"));
 const signed=proto.SignedTransaction.decode(outer.signedTransactionBytes!);
 const body=proto.TransactionBody.decode(signed.bodyBytes!);
 expect(body.transactionFee?.toString()).toBe("1500000");
 }
 await expect(prepareHcs("0.0.123",signer,{...action,maxFeeTinybars:0})).rejects.toThrow("fee limit");
});
