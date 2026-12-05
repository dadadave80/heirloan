import type {Application} from "./application";
import type {PaymentRequired} from "@x402/core/types";
import type {Receipt} from "./payments";
import type {TransferTerms} from "./native";

export type Payment={id:string;expires:number;header:string;native:TransferTerms};
export type Row<T=unknown>={application:Application;payer:string;quote:PaymentRequired;status:Stage;payment?:Payment;
  receipt?:Extract<Receipt,{status:"confirmed"}>;input?:T;vendor?:VendorAttempt;decision?:unknown;note?:string};
export type Stage="unpaid"|"settling"|"underwriting"|"risk-preparation"|"risk-settling"|"risk-observation"|"decided"|"expired"|"review-required";
export type VendorAttempt=Payment & {finding?:"flag"|"clear";url:string;quote:PaymentRequired;settled?:Extract<Receipt,{status:"confirmed"}>};
export type Sql={exec:(query:string,...args:(string|number|null)[])=>Iterable<Record<string,unknown>>};
export class Store {
  constructor(private sql:Sql, private atomic:<T>(fn:()=>T)=>T) {
    sql.exec("CREATE TABLE IF NOT EXISTS apps(id TEXT PRIMARY KEY, body TEXT NOT NULL, next INTEGER, generation INTEGER NOT NULL DEFAULT 0)");
    sql.exec("CREATE INDEX IF NOT EXISTS due ON apps(next)");
    sql.exec("CREATE TABLE IF NOT EXISTS proofs(tx TEXT PRIMARY KEY, app TEXT NOT NULL)");
  }
  get(id:string):Row|undefined {const row=Array.from(this.sql.exec("SELECT body FROM apps WHERE id=?",id))[0];return row?JSON.parse(String(row.body)):undefined;}
  create(row:Row) {this.sql.exec("INSERT OR IGNORE INTO apps(id,body) VALUES(?,?)",row.application.id,JSON.stringify(row));return this.get(row.application.id)!;}
  attach(row:Row,payment:Payment,now:number) {
    return this.atomic(()=>this.reserve(row,payment,now));
  }
  private reserve(row:Row,payment:Payment,now:number) {
    const current=this.get(row.application.id)!;
    if(current.status!=="unpaid") return current;
    const owner=Array.from(this.sql.exec("INSERT INTO proofs(tx,app) VALUES(?,?) ON CONFLICT(tx) DO NOTHING RETURNING app",payment.id,row.application.id));
    if(!owner.length) throw Error("Payment transaction already claimed");
    current.payment=payment;current.status="settling";
    this.sql.exec("UPDATE apps SET body=?,next=?,generation=generation+1 WHERE id=?",JSON.stringify(current),now,row.application.id);
    return current;
  }
  take(now:number) {
    const leased=Array.from(this.sql.exec("UPDATE apps SET next=?,generation=generation+1 WHERE id=(SELECT id FROM apps WHERE next<=? ORDER BY next,id LIMIT 1) RETURNING body,generation",now+90_000,now))[0];
    return leased?{row:JSON.parse(String(leased.body)) as Row,version:Number(leased.generation)}:undefined;
  }
  save(row:Row,version:number,next:number|null) {
    return Array.from(this.sql.exec("UPDATE apps SET body=?,next=?,generation=generation+1 WHERE id=? AND generation=? RETURNING id",JSON.stringify(row),next,row.application.id,version)).length===1;
  }
  next(){const v=Array.from(this.sql.exec("SELECT min(next) AS n FROM apps"))[0]?.n;return typeof v==="number"?v:null;}
}
