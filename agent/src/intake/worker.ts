import type {DurableObjectNamespace,DurableObjectState,Request as CFRequest} from "@cloudflare/workers-types";
import {advance,intake} from "./intake";
import {deploymentConfig,liveServices,type Env as IntakeEnv} from "./live";
import {Store} from "./store";

type Env=IntakeEnv & {APPLICATIONS:DurableObjectNamespace};
export class Applications {
  private store:Store;
  constructor(private ctx:DurableObjectState,private env:Env) {this.store=new Store(ctx.storage.sql,fn=>ctx.storage.transactionSync(fn));}
  private async wake() {
    const target=Date.now()+100;
    const current=await this.ctx.storage.getAlarm();
    if(current===null || current>target)await this.ctx.storage.setAlarm(target);
  }
  async fetch(req:Request) {
    try {return await intake(req,deploymentConfig(this.env),this.store,()=>liveServices(this.env),()=>this.wake());}
    catch {return new Response("Application configuration unavailable",{status:503});}
  }
  async alarm() {
    const next=this.store.next();
    if(next===null)return;
    // Persist a recovery wake before leasing any work, including while a provider is offline.
    await this.ctx.storage.setAlarm(Math.max(Date.now()+5000,next));
    if(next>Date.now()) return;
    await advance(this.store,liveServices(this.env));
    if((this.store.next()??Infinity)<=Date.now()) await this.wake();
  }
}
export default {
  fetch(request:CFRequest,env:Env) {
    const path=new URL(request.url).pathname;
    if(path!=="/apply" && !path.startsWith("/applications/"))return new Response(null,{status:404});
    const object=env.APPLICATIONS.get(env.APPLICATIONS.idFromName("hedera-296"));
    return object.fetch(request);
  }
};
