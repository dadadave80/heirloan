import type {
  DurableObjectNamespace,
  DurableObjectState,
  Request as CFRequest,
} from "@cloudflare/workers-types";
import { advance, intake } from "./intake";
import { deploymentConfig, liveServices, type Env as IntakeEnv } from "./live";
import { riskVendor } from "../risk/vendor";
import { publishEvent } from "./publish";
import { nativeAccount } from "./application";
import { network, usdc } from "./native";
import { Store } from "./store";

export { NameSync } from "../name-sync/worker";
type Env = IntakeEnv & {
  APPLICATIONS: DurableObjectNamespace;
  NAME_SYNC: DurableObjectNamespace;
};
export class Applications {
  private store: Store;
  constructor(
    private ctx: DurableObjectState,
    private env: Env,
  ) {
    this.store = new Store(ctx.storage.sql, (fn) =>
      ctx.storage.transactionSync(fn),
    );
  }
  private async wake() {
    const target = Date.now() + 100;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > target)
      await this.ctx.storage.setAlarm(target);
  }
  private services() {
    return liveServices(this.env, this.ctx.storage.sql, async (url, init) => {
      if (new URL(url).origin !== this.env.PUBLIC_ORIGIN)
        return fetch(url, init);
      const vendor = this.env.APPLICATIONS.get(
        this.env.APPLICATIONS.idFromName("risk-vendor-296"),
      );
      return (await vendor.fetch(
        new Request(url, init) as unknown as CFRequest,
      )) as unknown as Response;
    });
  }
  async fetch(req: Request) {
    if (new URL(req.url).pathname === "/risk-check")
      return riskVendor(this.ctx.storage.sql, this.env, req);
    try {
      return await intake(
        req,
        deploymentConfig(this.env),
        this.store,
        () => this.services(),
        () => this.wake(),
      );
    } catch {
      return new Response("Application configuration unavailable", {
        status: 503,
      });
    }
  }
  private async deliver() {
    const lease = this.store.takeEvent(Date.now());
    if (!lease) return;
    try {
      const row = this.store.get(lease.applicationId);
      if (!row) throw Error("Missing source application");
      const { state, next } = await publishEvent(lease, row, this.env);
      this.store.saveEvent(lease, state, next);
    } catch {
      this.store.saveEvent(lease, lease.state, Date.now() + 30_000);
    }
  }
  async alarm() {
    const due = () =>
      Math.min(
        this.store.next() ?? Infinity,
        this.store.nextEvent() ?? Infinity,
      );
    const next = due();
    if (!Number.isFinite(next)) return;
    if (next > Date.now()) {
      await this.ctx.storage.setAlarm(next);
      return;
    }
    // A persisted recovery alarm survives interruption between the external call and its CAS.
    await this.ctx.storage.setAlarm(Date.now() + 30_000);
    const [intakeResult] = await Promise.allSettled([
      Promise.resolve().then(() => {
        if ((this.store.next() ?? Infinity) <= Date.now())
          return advance(this.store, this.services());
      }),
      this.deliver(),
    ]);
    const remaining = due();
    if (Number.isFinite(remaining))
      await this.ctx.storage.setAlarm(
        Math.max(
          Date.now() + (intakeResult.status === "rejected" ? 30_000 : 500),
          remaining,
        ),
      );
  }
}
export default {
  async scheduled(_event: unknown, env: Env) {
    const ns = env.NAME_SYNC;
    await ns
      .get(ns.idFromName("product-296"))
      .fetch("https://internal/_wake", { method: "POST" });
  },
  fetch(request: CFRequest, env: Env) {
    const path = new URL(request.url).pathname;
    if (path === "/name-sync" || path.startsWith("/name-sync/")) {
      const ns = env.NAME_SYNC;
      return ns.get(ns.idFromName("product-296")).fetch(request);
    }
    if (request.method === "GET" && (path === "/" || path === "/apply")) {
      if (
        !/^https:\/\/[a-z0-9.-]+$/.test(env.PUBLIC_ORIGIN) ||
        !nativeAccount.test(env.APPLICATION_SELLER) ||
        !/^[1-9]\d{0,5}$/.test(env.APPLICATION_FEE_UNITS)
      )
        return new Response("Service terms unavailable", { status: 503 });
      return Response.json(
        {
          v: 1,
          name: "Heirloan",
          network,
          chainId: 296,
          asset: usdc,
          decimals: 6,
          amount: env.APPLICATION_FEE_UNITS,
          payTo: env.APPLICATION_SELLER,
          method: "POST",
          apply: env.PUBLIC_ORIGIN + "/apply",
          fields: [
            "name",
            "account",
            "principal",
            "termSeconds",
            "nonce",
            "expiry",
            "id",
            "consent",
          ],
          status: env.PUBLIC_ORIGIN + "/applications/{id}",
        },
        {
          headers: {
            "cache-control": "no-store",
            "access-control-allow-origin": "*",
          },
        },
      );
    }
    if (
      path !== "/risk-check" &&
      path !== "/apply" &&
      !path.startsWith("/applications/")
    )
      return new Response(null, { status: 404 });
    const object = env.APPLICATIONS.get(
      env.APPLICATIONS.idFromName(
        path === "/risk-check" ? "risk-vendor-296" : "hedera-296",
      ),
    );
    return object.fetch(request);
  },
};
