import {expect,test} from "bun:test";
import {privateKeyToAccount} from "viem/accounts";
import {applicationId, parseApplication, sponsorship, type Application} from "../src/intake/application";
import {inspectTransfer, signTransfer} from "../src/intake/native";

const signer=privateKeyToAccount(("0x"+"11".repeat(32)) as `0x${string}`);
const config={diamond:"0x0000000000000000000000000000000000000011",sponsor:"0x0000000000000000000000000000000000000022"} as const;
const fields={name:"borrower.eth",account:signer.address,principal:10000,termSeconds:7200,nonce:("0x"+"aa".repeat(32)) as `0x${string}`,expiry:1100};
async function signed():Promise<Application>{
 const id=applicationId(fields,config);
 return {...fields,id,consent:await signer.signTypedData(sponsorship(fields.account,id,fields.expiry,config))};
}
test("sponsorship commits to every application term and expires",async()=>{
 const a=await signed();expect(await parseApplication(a,config,1000)).toEqual(a);
 for(const changed of [{name:"other.eth"},{principal:10001},{expiry:1101},{nonce:("0x"+"bc".repeat(32))}])
  expect(parseApplication({...a,...changed},config,1000)).rejects.toThrow();
 expect(parseApplication(a,config,1100)).rejects.toThrow();
});
test("native proof has one expected debit, recipient and app-bound memo on every node",async()=>{
 const terms={payer:"0.0.123",seller:"0.0.234",feePayer:"0.0.345",amount:1000,memo:"heirloan:risk:abc"};
 const wire=await signTransfer(terms,signer,["0.0.3","0.0.4"],"0.0.345@1234.123456789");
 expect(inspectTransfer(wire,terms)).toEqual({id:"0.0.345@1234.123456789",expires:1354});
 for(const changed of [{seller:"0.0.999"},{payer:"0.0.124"},{memo:"heirloan:risk:xyz"},{amount:1001}])
  expect(()=>inspectTransfer(wire,{...terms,...changed})).toThrow();
});

import {Database} from "bun:sqlite";
import type {PaymentRequired} from "@x402/core/types";
import {advance,intake} from "../src/intake/intake";
import {Store,type Row} from "../src/intake/store";
import {mirrorId,network,usdc} from "../src/intake/native";
import {paymentHeader} from "../src/intake/payments";
import type {Services} from "../src/intake/live";
import type {UnderwritingInput} from "../src/underwriting";

const at=1_800_000_000;
const testPayer="0.0.123",seller="0.0.234",feePayer="0.0.345",appFee=10000;
async function applicant(n:string) {
 const f={...fields,nonce:("0x"+n.repeat(32)) as `0x${string}`,expiry:at+3600};
 const id=applicationId(f,config);
 return {...f,id,consent:await signer.signTypedData(sponsorship(f.account,id,f.expiry,config))};
}
function fixture() {
 const db=new Database(":memory:");
 const open=()=>new Store({exec:(q,...args)=>db.query(q).all(...args) as Record<string,unknown>[]},fn=>db.transaction(fn)());
 const store=open();
 const q=(id:string):PaymentRequired=>({x402Version:2,resource:{url:"https://example.test/applications/"+id,description:id,mimeType:"application/json"},
   accepts:[{scheme:"exact",network,asset:usdc,amount:String(appFee),payTo:seller,maxTimeoutSeconds:120,extra:{feePayer,assetTransferMethod:"cryptoTransfer"}}]});
 const confirmed=new Set<string>();
 const settles:string[]=[],buys:string[]=[];
 let verifyFails=false,signs=0,lostVendorResponse=true;
 const svc:Services={
   identity:async()=>({account:signer.address,payer:testPayer}),quote:async id=>q(id),
   verify:async()=>{if(verifyFails)throw new Error("Temporary verification failure");},
   settle:async(_h,_q,_p,id)=>{settles.push(id);confirmed.add(id);throw Error("Response lost after settlement");},
   reconcile:async id=>confirmed.has(id)?{status:"confirmed",transactionId:mirrorId(id),timestamp:(at+10)+".000000000"}:{status:"pending"},
   prepare:async r=>{
     const input:UnderwritingInput={applicationId:r.application.id,principal:10000,termSeconds:7200,decisionAt:at,
       snapshot:{chainId:296,accountId:testPayer,evmAddress:signer.address,blockNumber:123,consensusTimestamp:at+".000000000",repaid:0,defaulted:0,active:0},
       calibration:{id:"unit",defaultCases:100,flaggedDefaults:90,repayCases:100,flaggedRepayments:5},
       prior:{provider:"simulation",model:"fixture",requestId:"fixture",priorBps:1000,flagGivenDefaultBps:9000,flagGivenRepayBps:500},
       risk:{freeCredit:100000,edgeHeadroom:100000,dailyRemaining:100000,checkBudget:1000,paused:false},
       quote:{id:"risk-quote",asset:usdc,price:10,expiresAt:at+120}};
     return {input,quote:q("risk"),url:"https://risk.test/risk-check"};
   },
   signRisk:async r=>{signs++;return {id:feePayer+"@1800000000.200000000",expires:at+120,header:"same-signed-vendor-proof",native:{payer:seller,seller:"0.0.999",feePayer,memo:r.application.id,amount:10},
     url:"https://risk.test/risk-check",quote:q("risk")};},
   payRisk:async(_r,v)=>{buys.push(v.header);confirmed.add(v.id);if(lostVendorResponse){lostVendorResponse=false;throw Error("Lost response");}return "clear";}
 };
 const send=async(a:Application,header?:string)=>intake(new Request("https://example.test/apply",{method:"POST",body:JSON.stringify(a),
   headers:header?{"PAYMENT-SIGNATURE":header}:{}}),config,store,()=>svc,async()=>{},at*1000);
 const pay=async(a:Application,nanos="100000000")=>{
   const id=feePayer+"@"+at+"."+nanos;
   const header=paymentHeader(q(a.id),await signTransfer({payer:testPayer,seller,feePayer,amount:appFee,memo:"heirloan:apply:"+a.id},signer,["0.0.3"],id));
   return {id,header};
 };
 return {store,open,svc,q,send,pay,settles,buys,signs:()=>signs,setInvalid:(v:boolean)=>{verifyFails=v;}};
}
test("native settlement survives an ambiguous response and recreating the service; one vendor proof is reused",async()=>{
 const f=fixture(),a=await applicant("11"),p=await f.pay(a);
 expect((await f.send(a)).status).toBe(402);
 expect((await f.send(a,p.header)).status).toBe(202);
 expect((await f.send(a,p.header)).status).toBe(202);
 const clock=(n:number)=>(at+n)*1000;
 for(const t of [0,30,30,30,30,60,60])expect(await advance(f.open(),f.svc,clock(t))).toBe(true);
 const row=f.store.get(a.id)!;
 expect(row.status).toBe("decided");expect((row.decision as {action:string}).action).toBe("lend");
 expect(f.settles).toEqual([p.id]);expect(f.signs()).toBe(1);
 expect(f.buys).toEqual(["same-signed-vendor-proof","same-signed-vendor-proof"]);
 const response=await intake(new Request("https://example.test/applications/"+a.id),config,f.store,()=>{throw Error("Provider down");},async()=>{});
 expect(response.status).toBe(200);expect(response.headers.has("PAYMENT-RESPONSE")).toBe(true);
 const displayed=await response.text();
 for(const secret of ["same-signed-vendor-proof",a.consent,p.header])expect(displayed).not.toContain(secret);
});
test("invalid proofs do not reserve rows; native ID reuse cannot displace another applicant",async()=>{
 const f=fixture(),a=await applicant("11"),b=await applicant("22"),pa=await f.pay(a),pb=await f.pay(b);
 await f.send(a);await f.send(b);
 expect((await f.send(b,pa.header)).status).toBe(400);
 f.setInvalid(true);expect((await f.send(a,pa.header)).status).toBe(503);f.setInvalid(false);
 expect((await f.send(a,pa.header)).status).toBe(202);
 expect((await f.send(b,pb.header)).status).toBe(409);
 expect(f.store.get(b.id)?.status).toBe("unpaid");
 expect((await f.send(b,(await f.pay(b,"300000000")).header)).status).toBe(202);
});
test("stale leases cannot overwrite a newer job and a retrying job leaves other applications runnable",async()=>{
 const f=fixture(),a=await applicant("11"),b=await applicant("22");
 for(const [i,v] of [a,b].entries())await f.send(v,(await f.pay(v,String(i+1).padStart(9,"0"))).header);
 const first=f.store.take(at*1000)!;
 const second=f.store.take(at*1000)!;expect(first.row.application.id).not.toBe(second.row.application.id);
 const recovered=f.open().take(at*1000+90001)!;
 expect(f.store.save(first.row.application.id===recovered.row.application.id?first.row:second.row,first.version,null)).toBe(false);
});
