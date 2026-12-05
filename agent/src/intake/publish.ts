import { privateKeyToAccount } from "viem/accounts";
import { applicationPaymentBook, riskPaymentBook } from "../books";
import { broadcastHcs, hcsReceipt, prepareHcs, verifyMessage, verifyTopic, type PreparedHcs } from "../hcs";
import { messagesFor, type JournalRecord } from "../journal";
import type { UnderwritingDecision } from "../underwriting";
import { observe, OutcomeMismatch, type Watch } from "./outcome";
import { advanceOffer } from "./offer";
import type { Env } from "./live";
import type { EventLease, Row } from "./store";

export function publicRecord(lease: EventLease, row: Row): JournalRecord {
  const applicationId = row.application.id;
  if (lease.applicationId !== applicationId) throw Error("Journal source application mismatch");
  if (lease.kind === "decision") {
    const d = row.decision as UnderwritingDecision | undefined;
    if (row.status !== "decided" || d?.applicationId !== applicationId || !["lend","decline"].includes(d.action))
      throw Error("Missing final underwriting decision");
    return {v:1, id:applicationId + ":decision", type:"decision", applicationId, body:{...d, normalizedName:row.application.name, operatingAccount:row.application.account, evidenceTxIds:[row.receipt?.transactionId,row.vendor?.settled?.transactionId].filter(Boolean)}};
  }
  const risk = lease.kind === "risk-paid";
  const payment = risk ? row.vendor : row.payment;
  const receipt = risk ? row.vendor?.settled : row.receipt;
  if (!payment || !receipt) throw Error("Missing settled payment evidence");
  const counterparty = risk || ["0.0.11736783","0.0.11736454","0.0.10499114"].includes(payment.native.payer) ? "in-house" : "unverified";
  return (risk ? riskPaymentBook : applicationPaymentBook)({
    transactionId:receipt.transactionId, timestamp:receipt.timestamp, payer:payment.native.payer,
    seller:payment.native.seller, amount:payment.native.amount, applicationId, counterparty,
  });
}

type Cursor = {
  confirmed: {id:string; timestamp:string; sequence:number; feeTinybars:number}[];
  pending?: PreparedHcs;
};

export async function publishEvent(lease: EventLease, row: Row, env: Env): Promise<{state:unknown; next:number|null}> {
  if (lease.kind === "offer") return advanceOffer(lease, row, env);
  if (env.HCS_TOPIC_ID !== "0.0.11737491" || !env.RISK_BUYER_KEY || env.APPLICATION_SELLER !== "0.0.11736783")
    throw Error("Expected the funded project topic and publisher");
  const signer = privateKeyToAccount(env.RISK_BUYER_KEY);
  if (signer.address !== "0x27948195325941D2Cb528c075338335EdF02c79C") throw Error("Unexpected journal signer");
  const watch = lease.kind === "loan-active" || lease.kind === "loan-terminal" ? lease.state as Watch : undefined;
  if (watch && !watch.record) {
    try { return await observe(row,watch,env); }
    catch (error) {
      if (error instanceof OutcomeMismatch) return {state:{...watch,status:"review-required"},next:null};
      throw error;
    }
  }
  const messages = await messagesFor(watch?.record ?? publicRecord(lease,row));
  const state: Cursor = {confirmed:[], ...(lease.state ?? {})};
  const message = messages[state.confirmed.length];
  if (message === undefined) throw Error("Journal cursor exceeds message count");
  if (!state.pending) {
    if (!state.confirmed.length) await verifyTopic(env.HCS_TOPIC_ID, signer);
    const pending = await prepareHcs(env.APPLICATION_SELLER, signer, {type:"submit",topic:env.HCS_TOPIC_ID,message});
    return {state:{...state,pending},next:Date.now()};
  }
  const receipt = await hcsReceipt(state.pending.id);
  if (!receipt) {
    if (Date.now()/1000 >= state.pending.expires) {
      // Require the Mirror index to pass the validity window before replacing an unseen transaction.
      const url = "https://testnet.mirrornode.hedera.com/api/v1/blocks?limit=1&order=desc";
      const response = await fetch(url, {signal:AbortSignal.timeout(10000)});
      if (!response.ok) throw Error("Hedera Mirror tip unavailable");
      const tip: {blocks:{timestamp:{to:string}}[]} = await response.json();
      if (Number(tip.blocks[0]?.timestamp.to) > state.pending.expires + 120 && !await hcsReceipt(state.pending.id))
        return {state:{...watch,confirmed:state.confirmed,pending:undefined},next:Date.now()};
    } else await broadcastHcs(state.pending);
    return {state,next:Date.now()+5000};
  }
  const sequence = await verifyMessage(env.HCS_TOPIC_ID, receipt.consensus_timestamp, message);
  const confirmed = [...state.confirmed,{id:state.pending.id,timestamp:receipt.consensus_timestamp,sequence,feeTinybars:receipt.charged_tx_fee}];
  return {state:{...watch,confirmed,pending:undefined},next:confirmed.length === messages.length ? null : Date.now()};
}
