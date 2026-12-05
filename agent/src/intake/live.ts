import {createPublicClient,decodeAbiParameters,getAddress,http,isAddress,keccak256,pad,toEventSelector,toHex,zeroAddress,type Address,type Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {hederaTestnet} from "viem/chains";
import {decodePaymentRequiredHeader} from "@x402/core/http";
import type {PaymentRequired} from "@x402/core/types";
import {deployment,heirloanAbi} from "../../../web/generated/heirloan";
import {readAgentIdentity} from "../identity/live";
import {DEMO_POLICY,calibratedLikelihoods,decideUnderwriting,type Calibration,type UnderwritingInput} from "../underwriting";
import {estimateWithGroq} from "../groq";
import {accountId,challenge,json,paymentHeader,reconcile,submitPayment,unwrap,verifyPayment} from "./payments";
import {demand,nativeAccount,type Application} from "./application";
import {mirrorId,network,signTransfer,usdc} from "./native";
import type {Row,VendorAttempt} from "./store";

export type Env={
  PUBLIC_ORIGIN:string; SPONSOR_ADDRESS:string; APPLICATION_SELLER:string; APPLICATION_FEE_UNITS:string;
  HEDERA_RPC_URL?:string; SEPOLIA_RPC_URL?:string; GROQ_FREE_TIER?:string; GROQ_API_KEY?:string;
  CALIBRATION_JSON?:string; RISK_ORIGIN?:string; RISK_SELLER?:string; RISK_PRICE_UNITS?:string; RISK_BUYER_KEY?:Hex;
};
const mirror="https://testnet.mirrornode.hedera.com";
type Log={data:Hex;topics:Hex[];timestamp:string;index:number};
export type Prepared={input:UnderwritingInput;quote:PaymentRequired;url:string};
export type Identity={account:Address;payer:string};
export type Services={
  identity:(name:string)=>Promise<Identity>;
  quote:(id:string)=>Promise<PaymentRequired>;
  verify:typeof verifyPayment; settle:typeof submitPayment; reconcile:typeof reconcile;
  prepare:(r:Row)=>Promise<Prepared>;
  signRisk:(r:Row<Prepared>)=>Promise<VendorAttempt>;
  payRisk:(r:Row,v:VendorAttempt)=>Promise<"flag"|"clear"|null>;
};
function origin(value:unknown) {
  if(typeof value!=="string") throw Error("Missing service origin");
  const u=new URL(value);
  if(u.protocol!=="https:" || u.origin!==value) throw Error("Expected fixed HTTPS origin");
  return u.origin;
}
export function deploymentConfig(env:Env) {
  if(!deployment || deployment.chainId!==296 || !isAddress(env.SPONSOR_ADDRESS) || getAddress(env.SPONSOR_ADDRESS)===zeroAddress) throw Error("Testnet product deployment required");
  return {diamond:deployment.diamond,sponsor:getAddress(env.SPONSOR_ADDRESS)};
}
function readiness(env:Env) {
  const c=deploymentConfig(env);
  const site=origin(env.PUBLIC_ORIGIN),vendor=origin(env.RISK_ORIGIN);
  if(!nativeAccount.test(env.APPLICATION_SELLER) || !nativeAccount.test(env.RISK_SELLER??"") || env.RISK_SELLER===env.APPLICATION_SELLER ||
      !/^[1-9]\d{0,5}$/.test(env.APPLICATION_FEE_UNITS)) throw Error("Configure distinct testnet sellers and fee");
  if(env.GROQ_FREE_TIER!=="verified" || !env.GROQ_API_KEY?.trim()) throw Error("Verified free provider configuration required");
  if(!env.RISK_BUYER_KEY || privateKeyToAccount(env.RISK_BUYER_KEY).address!==c.sponsor) throw Error("Dedicated sponsor risk signer required");
  const calibration=JSON.parse(env.CALIBRATION_JSON??"null") as Calibration|null;
  if(!calibration) throw Error("Verified held-out check calibration required");
  calibratedLikelihoods(calibration);
  return {c,site,vendor,calibration};
}
async function logs(diamond:Address,timestamp:string,topic0:Hex,index:number,account:Address,since?:number) {
  const path="/api/v1/contracts/"+diamond+"/results/logs";
  const q=new URLSearchParams({limit:"100",order:"asc",topic0,["topic"+index]:pad(account.toLowerCase() as Hex,{size:32})});
  if(since!==undefined) q.append("timestamp","gte:"+since);
  q.append("timestamp","lte:"+timestamp);
  const rows:Log[]=[];
  let page:string|null=path+"?"+q;
  while(page) {
    const target=new URL(page,mirror);
    if(target.origin!==mirror || target.pathname.toLowerCase()!==path.toLowerCase()) throw Error("Invalid Mirror pagination");
    const res: {logs:Log[];links:{next:string|null}}=await json(target.href);
    rows.push(...res.logs); page=res.links.next;
    // Fail closed if pagination exceeds a free-tier Worker's request budget.
    if(page && rows.length>=1500) throw Error("History exceeds verified intake page budget");
  }
  return rows;
}
async function readRisk(c:ReturnType<typeof deploymentConfig>,a:Application,payer:string,env:Env) {
  const tip=await json<{blocks:{number:number;timestamp:{to:string}}[]}>(mirror+"/api/v1/blocks?limit=1&order=desc");
  const block=tip.blocks[0];
  if(!block || !Number.isSafeInteger(block.number) || !/^\d+\.\d{9}$/.test(block.timestamp.to)) throw Error("Invalid Mirror snapshot");
  const client=createPublicClient({chain:hederaTestnet,transport:http(env.HEDERA_RPC_URL||"https://testnet.hashio.io/api")});
  if(await client.getChainId()!==296) throw Error("Wrong Hedera chain");
  const params={address:c.diamond,abi:heirloanAbi,blockNumber:BigInt(block.number)} as const;
  const day=Math.floor(Number(block.timestamp.to)/86400)*86400;
  const [root,child,limits,repays,defaults,increases]=await Promise.all([
    client.readContract({...params,functionName:"account",args:[c.sponsor]}),client.readContract({...params,functionName:"account",args:[a.account]}),
    client.readContract({...params,functionName:"limits"}),
    logs(c.diamond,block.timestamp.to,toEventSelector("Repaid(uint256,address,uint256,uint256,uint256,uint256)"),2,a.account),
    logs(c.diamond,block.timestamp.to,toEventSelector("Defaulted(uint256,address,uint256)"),2,a.account),
    logs(c.diamond,block.timestamp.to,toEventSelector("DelegationChanged(address,address,bytes32,uint256,uint256)"),1,c.sponsor,day)
  ]);
  const gross=increases.reduce((sum,l)=>{
    const [oldAmount,newAmount]=decodeAbiParameters([{type:"uint256"},{type:"uint256"}],l.data);
    return sum+(newAmount>oldAmount?newAmount-oldAmount:0n);
  },0n);
  const units=(x:bigint)=>Number(x<0n?0n:x>BigInt(DEMO_POLICY.maxPrincipal)?BigInt(DEMO_POLICY.maxPrincipal):x);
  const eligible=child.parent===zeroAddress || child.parent.toLowerCase()===c.sponsor.toLowerCase();
  return {snapshot:{chainId:296 as const,accountId:payer,evmAddress:a.account,blockNumber:block.number,consensusTimestamp:block.timestamp.to,repaid:repays.length,defaulted:defaults.length,active:child.activeLoan===0n?0:1},
    risk:{freeCredit:units(root.limit-root.debt),edgeHeadroom:eligible?units(limits.edgeCap-child.incoming):0,
      dailyRemaining:units(limits.dailyCap-gross),checkBudget:DEMO_POLICY.maxCheckSpend,paused:limits.paused}};
}
const requestBody=(r:Row)=>JSON.stringify({applicationId:r.application.id,name:r.application.name,account:r.application.account,accountId:r.payer});
export function liveServices(env:Env):Services {
  const {c,site,vendor,calibration}=readiness(env);
  return {
    async identity(name) {
      const result=await readAgentIdentity(name,{sepoliaRpc:env.SEPOLIA_RPC_URL,hederaRpc:env.HEDERA_RPC_URL});
      return {account:result.account,payer:await accountId(result.account)};
    },
    quote:id=>challenge(site,id,env.APPLICATION_SELLER,Number(env.APPLICATION_FEE_UNITS)),
    verify:verifyPayment,settle:submitPayment,reconcile,
    async prepare(r) {
      const a=r.application;
      const [live,who,riskBuyer,supported]=await Promise.all([readRisk(c,a,r.payer,env),this.identity(a.name),accountId(c.sponsor),challenge(site,a.id,env.RISK_SELLER!,1)]);
      demand(who.account===a.account && who.payer===r.payer,"Applicant identity changed");
      demand(riskBuyer===env.APPLICATION_SELLER && riskBuyer!==env.RISK_SELLER,"Unexpected underwriter account");
      const url=vendor+"/risk-check";
      const res=await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),headers:{"content-type":"application/json"},body:requestBody(r)});
      if(res.status!==402) throw Error("Expected vendor's unpaid challenge");
      const q=decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")??"");
      const offer=q.accepts[0];
      demand(q.x402Version===2 && q.resource?.url===url && q.accepts.length===1 && offer?.network===network && offer.asset===usdc && offer.scheme==="exact" &&
        offer.payTo===env.RISK_SELLER && offer.maxTimeoutSeconds===120 && /^[1-9]\d{0,5}$/.test(offer.amount) &&
        offer.extra.feePayer===supported.accepts[0]!.extra.feePayer && offer.extra.assetTransferMethod==="cryptoTransfer" &&
        Object.keys(offer.extra).sort().join(",")==="assetTransferMethod,feePayer","Invalid risk vendor terms");
      const prior=await estimateWithGroq({plan:"free",apiKey:env.GROQ_API_KEY!},live.snapshot,a.termSeconds,calibration);
      const now=Math.floor(Date.now()/1000);
      const quote={id:keccak256(toHex(JSON.stringify([a.id,q]))),asset:usdc,price:Number(offer.amount),expiresAt:now+120} as const;
      const input:UnderwritingInput={...live,applicationId:a.id,calibration,prior,decisionAt:now,principal:a.principal,termSeconds:a.termSeconds,quote};
      decideUnderwriting(input);
      return {input,quote:q,url};
    },
    async signRisk(r) {
      const p=r.input!;
      demand(decideUnderwriting(p.input).action==="buy-check" && p.input.quote.expiresAt>Math.floor(Date.now()/1000),"Risk quote expired or disallowed");
      const terms=p.quote.accepts[0]!;
      const native={payer:env.APPLICATION_SELLER,seller:env.RISK_SELLER!,feePayer:String(terms.extra.feePayer),amount:Number(terms.amount),memo:"heirloan:risk:"+r.application.id};
      const nodes=await json<{nodes:{node_account_id:string}[]}>(mirror+"/api/v1/network/nodes?limit=3");
      const random=crypto.getRandomValues(new Uint32Array(1))[0]!;
      const now=Date.now()-2000;
      const nanos=(now%1000)*1e6+(random%1e6);
      const id=native.feePayer+"@"+Math.floor(now/1000)+"."+String(nanos).padStart(9,"0");
      const wire=await signTransfer(native,privateKeyToAccount(env.RISK_BUYER_KEY!),nodes.nodes.map(v=>v.node_account_id),id);
      const header=paymentHeader(p.quote,wire);
      return {...unwrap(header,p.quote,native.payer,native.memo),header,url:p.url,quote:p.quote};
    },
    async payRisk(r,v) {
      const res=await fetch(v.url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),headers:{"content-type":"application/json","PAYMENT-SIGNATURE":v.header,"Idempotency-Key":r.application.id},body:requestBody(r)});
      if(!res.ok) return null;
      const obs=await res.json() as {applicationId:string;transactionId:string;finding:string};
      return obs.applicationId===r.application.id && obs.transactionId===mirrorId(v.id) && (obs.finding==="flag"||obs.finding==="clear") ? obs.finding : null;
    }
  };
}
