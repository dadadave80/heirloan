import type { DurableObjectState } from "@cloudflare/workers-types";
import {
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  http,
  isAddress,
  isHex,
  keccak256,
  parseTransaction,
  TransactionReceiptNotFoundError,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { deployment, heirloanAbi } from "../../../web/generated/heirloan";
import { identitySnapshot } from "../identity/live";
import {
  accountListKey,
  discoverIdentity,
  preferenceContainsUsdc,
  proofTypes,
  verifyProof,
  type IdentityReader,
} from "../identity/records";
import { recordCalls, setters } from "../identity/publish-records";
import { boundedBody } from "../intake/intake";
import { numericAccount } from "../identity/service";
import { projectOwner, registry, recordRoles } from "./registry";
import {
  NameStore,
  seedAddress,
  type NameProof,
  type Edge,
  type Signed,
} from "./store";

type Env = {
  SEPOLIA_RPC_URL?: string;
  HEDERA_RPC_URL?: string;
  NAME_SYNC_MODE?: "read-only" | "scoped-writes";
  NAME_SYNC_KEY?: Hex;
  NAME_SYNC_ADDRESS?: Address;
  NAME_SYNC_RESOLVER?: Address;
};
const mirror = "https://testnet.mirrornode.hedera.com";
const json = async <T>(url: string): Promise<T> => {
  const r = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw Error("Mirror unavailable");
  return r.json() as Promise<T>;
};
const response = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    },
  });
export async function acceptNestedProof(
  store: NameStore,
  p: NameProof,
  read: (
    name: string,
  ) => Promise<
    Pick<IdentityReader, "now" | "hasCode" | "validContractSignature">
  >,
) {
  if (
    !p ||
    !isAddress(p.account) ||
    !isHex(p.signature) ||
    p.signature.length > 4100 ||
    typeof p.expiresAt !== "string" ||
    !/^\d{1,13}$/.test(p.expiresAt)
  )
    throw Error("Malformed public proof");
  const account = getAddress(p.account),
    edge = store.edge(account);
  if (!edge || store.desired(edge) !== p.name) return false;
  const reader = await read(p.name);
  await verifyProof(
    p.name,
    account,
    encodeAbiParameters(proofTypes, [BigInt(p.expiresAt), p.signature]),
    reader,
  );
  store.saveProof({
    account,
    name: p.name,
    expiresAt: p.expiresAt,
    signature: p.signature,
  });
  return true;
}
export class NameSync {
  private store: NameStore;
  constructor(
    private ctx: DurableObjectState,
    private env: Env,
  ) {
    this.store = new NameStore(ctx.storage.sql, (fn) =>
      ctx.storage.transactionSync(fn),
    );
  }
  async fetch(req: Request) {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/_wake") {
      await this.wake();
      return response({ status: "scheduled" });
    }
    if (req.method === "GET") {
      // Cron registration can lag the first deployment. An empty object schedules one initial scan.
      if (!this.store.cursor() && (await this.ctx.storage.getAlarm()) === null)
        await this.ctx.storage.setAlarm(Date.now() + 500);
      if (path === "/name-sync") {
        const after = new URL(req.url).searchParams.get("after");
        if (after && !/^\d{10}\.\d{9}-\d{8}$/.test(after))
          return response({ error: "Invalid page cursor" }, 400);
        return response(this.store.status(after));
      }
      const account = path.split("/")[2] ?? "";
      if (path.split("/").length === 3 && isAddress(account)) {
        const edge = this.store.edge(getAddress(account));
        return response(
          edge ?? { error: "No indexed delegation" },
          edge ? 200 : 404,
        );
      }
    }
    if (path === "/name-sync/consent" && req.method === "POST") {
      try {
        const p = (await boundedBody(req)) as NameProof;
        const matched = await acceptNestedProof(
          this.store,
          p,
          async (name) =>
            (
              await identitySnapshot(name, {
                sepoliaRpc: this.env.SEPOLIA_RPC_URL,
                hederaRpc: this.env.HEDERA_RPC_URL,
              })
            ).reader,
        );
        if (!matched)
          return response({ error: "No matching nested-name delegation" }, 409);
        await this.ctx.storage.setAlarm(Date.now() + 500);
        return response({ name: p.name, status: "pending" }, 202);
      } catch {
        return response(
          { error: "Could not verify the nested-name consent" },
          400,
        );
      }
    }
    return response({ error: "Unknown name sync route" }, 404);
  }
  async alarm() {
    // A persisted alarm restarts the process after an isolate exit or a transport failure.
    await this.ctx.storage.setAlarm(Date.now() + 60000);
    await this.tick();
  }
  async wake() {
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null || existing > Date.now() + 1000)
      await this.ctx.storage.setAlarm(Date.now() + 500);
  }
  private async tick() {
    if (!deployment || deployment.chainId !== 296)
      throw Error("Missing product deployment");
    const tip = await json<{
      blocks: { number: number; timestamp: { to: string } }[];
    }>(mirror + "/api/v1/blocks?limit=1&order=desc");
    const b = tip.blocks[0];
    if (!b || !Number.isSafeInteger(b.number))
      throw Error("Missing confirmed Hedera block");
    await this.store.scan(deployment.diamond, b.timestamp.to, json);
    const pending = this.store.pending();
    const edge = this.store.next();
    if (!pending && !edge) return;
    const ens = await registry(this.env.SEPOLIA_RPC_URL);
    if (pending) {
      const client = ens.client;
      try {
        const r = await client.getTransactionReceipt({ hash: pending.hash });
        if (
          r.to?.toLowerCase() !== pending.to.toLowerCase() ||
          r.from.toLowerCase() !== this.env.NAME_SYNC_ADDRESS?.toLowerCase()
        )
          throw Error("Unexpected registrar receipt");
        const safe = await client.getBlock({ blockTag: "safe" });
        if (r.blockNumber <= safe.number!)
          this.store.receipt(pending, r.blockNumber, r.status === "success");
      } catch (e) {
        if (!(e instanceof TransactionReceiptNotFoundError)) throw e;
        if (this.env.NAME_SYNC_MODE !== "scoped-writes") return;
        if (keccak256(pending.raw) !== pending.hash)
          throw Error("Journal hash mismatch");
        const current = await this.relayAllowed(pending, BigInt(b.number), ens);
        if (!current) {
          this.store.invalidated(pending);
          return;
        }
        this.store.beforeRelay(pending);
        if (
          (await client.sendRawTransaction({
            serializedTransaction: pending.raw,
          })) !== pending.hash
        )
          throw Error("Unexpected Sepolia relay hash");
      }
      return;
    }
    const e = edge!;
    try {
      await this.reconcile(e, BigInt(b.number), ens);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Operation failed";
      this.store.progress(
        e,
        this.store.desired(e),
        "failed",
        publicReason(msg),
        300000,
        { hedera: String(b.number) },
      );
    }
  }
  private async relayAllowed(
    p: Signed,
    block: bigint,
    ens: Awaited<ReturnType<typeof registry>>,
  ) {
    const edge = this.store.edge(p.account),
      proof = this.store.proof(p.account);
    if (
      !edge ||
      this.store.desired(edge) !== p.name ||
      !proof ||
      proof.name !== p.name ||
      BigInt(p.expiresAt) <= BigInt(Math.floor(Date.now() / 1000))
    )
      return false;
    const hedera = createPublicClient({
      chain: hederaTestnet,
      transport: http(
        this.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api",
      ),
    });
    if ((await hedera.getChainId()) !== 296)
      throw Error("Wrong Hedera network");
    const account = await hedera.readContract({
      address: deployment!.diamond,
      abi: heirloanAbi,
      functionName: "account",
      args: [p.account],
      blockNumber: block,
    });
    if (account.parent !== edge.parent || !account.incoming) return false;
    if (!this.env.NAME_SYNC_ADDRESS || !this.env.NAME_SYNC_RESOLVER)
      return false;
    if (p.purpose === "publish-records") {
      const entry = await ens.walk(p.name);
      return (
        entry.state.status === 2 &&
        entry.state.latestOwner === projectOwner &&
        (await ens.resolver(p.name)) === p.to &&
        p.to === getAddress(this.env.NAME_SYNC_RESOLVER)
      );
    }
    const entry = await ens.walk(p.name);
    if (entry.state.status !== 0) return false;
    const intent = await ens.create(
      p.name,
      p.name.slice(p.name.indexOf(".") + 1),
      getAddress(this.env.NAME_SYNC_ADDRESS),
      getAddress(this.env.NAME_SYNC_RESOLVER),
    );
    return (
      intent.purpose === p.purpose &&
      intent.to === p.to &&
      intent.data === parseTransaction(p.raw).data
    );
  }
  private async reconcile(
    e: Edge,
    block: bigint,
    ens: Awaited<ReturnType<typeof registry>>,
  ) {
    if (!e.label) {
      this.store.bindLabel(e.account, await numericAccount(e.account));
      e = this.store.edge(e.account)!;
    }
    const name = this.store.desired(e);
    const progress = (
      status: string,
      detail: string,
      delay: number,
      ensBlock?: bigint,
    ) =>
      this.store.progress(e, name, status, detail, delay, {
        hedera: block.toString(),
        ens: ensBlock?.toString(),
      });
    if (!name) {
      progress("pending", "Waiting for parent name", 30000);
      return;
    }
    const h = createPublicClient({
      chain: hederaTestnet,
      transport: http(
        this.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api",
      ),
    });
    if ((await h.getChainId()) !== 296) throw Error("Wrong Hedera network");
    const row = await h.readContract({
      address: deployment!.diamond,
      abi: heirloanAbi,
      functionName: "account",
      args: [e.account],
      blockNumber: block,
    });
    if (row.parent !== e.parent)
      throw Error("Parent differs from confirmed Hedera edge");
    if (row.incoming === 0n) {
      progress(
        "inactive",
        "Zero delegation; financial history retained",
        86400000,
      );
      return;
    }
    const entry = await ens.walk(name);
    if (
      entry.state.status !== 0 &&
      (entry.state.status !== 2 || entry.state.latestOwner !== projectOwner)
    )
      throw Error("Nested name unavailable or owned by another account");
    const snapshot = await identitySnapshot(name, {
      sepoliaRpc: this.env.SEPOLIA_RPC_URL,
      hederaRpc: this.env.HEDERA_RPC_URL,
      universalResolver: ens.universal,
    });
    const proof = this.store.proof(e.account);
    if (entry.state.status === 2) {
      await ens.resolver(name);
      try {
        const actual = await discoverIdentity(name, snapshot.reader);
        if (
          actual.account === e.account &&
          actual.paymentAddress === e.account &&
          (!proof || actual.expiresAt >= BigInt(proof.expiresAt))
        ) {
          progress(
            "succeeded",
            "Nested name and signed operating account verified",
            Math.min(
              86400000,
              Number(actual.expiresAt - snapshot.reader.now) * 1000,
            ),
            snapshot.ensBlock,
          );
          return;
        }
      } catch {
        /* Incomplete records can be repaired only with matching consent and authority below. */
      }
    }
    if (!proof) {
      progress(
        "pending",
        "Waiting for consent signed for this nested name",
        300000,
        snapshot.ensBlock,
      );
      return;
    }
    await verifyProof(
      name,
      e.account,
      encodeAbiParameters(proofTypes, [
        BigInt(proof.expiresAt),
        proof.signature,
      ]),
      snapshot.reader,
    );
    const {
      NAME_SYNC_ADDRESS: operator,
      NAME_SYNC_KEY: key,
      NAME_SYNC_RESOLVER: ownedResolver,
    } = this.env;
    if (
      this.env.NAME_SYNC_MODE !== "scoped-writes" ||
      !operator ||
      !key ||
      !ownedResolver
    ) {
      progress(
        "pending",
        "Waiting for the scoped Sepolia operator",
        300000,
        snapshot.ensBlock,
      );
      return;
    }
    const signer = privateKeyToAccount(key);
    if (
      signer.address !== getAddress(operator) ||
      signer.address === projectOwner ||
      signer.address === seedAddress ||
      !isAddress(ownedResolver) ||
      getAddress(ownedResolver) === zeroAddress
    )
      throw Error("Invalid scoped signing configuration");
    let intent: { to: Address; data: Hex; purpose: string };
    if (entry.state.status === 0) {
      const parent = name.slice(name.indexOf(".") + 1);
      intent = await ens.create(
        name,
        parent,
        signer.address,
        getAddress(ownedResolver),
      );
    } else {
      if (
        (await ens.resolver(name)) !== getAddress(ownedResolver) ||
        (await ens.roleBitmap(ownedResolver, signer.address)) !== recordRoles
      )
        throw Error("Resolver requires its owner's scoped permission");
      const oldAccounts = await snapshot.reader.data(accountListKey),
        oldPay = await snapshot.reader.paymentAddress(),
        oldPreference = await snapshot.reader.data("payment-preference");
      if (
        (oldAccounts !== "0x" &&
          oldAccounts.toLowerCase() !==
            encodeAbiParameters(
              [{ type: "address" }],
              [e.account],
            ).toLowerCase()) ||
        (oldPay && oldPay !== e.account) ||
        (oldPreference !== "0x" && !preferenceContainsUsdc(oldPreference))
      )
        throw Error("Conflicting existing identity records");
      const calls = recordCalls({
        name,
        account: e.account,
        owner: projectOwner,
        paymentAddress: e.account,
        context:
          "Hedera testnet credit account sponsored under " +
          name.slice(name.indexOf(".") + 1),
        webEndpoint:
          "https://heirloan.vercel.app/#account-" + e.account.toLowerCase(),
        expiresAt: BigInt(proof.expiresAt),
        signature: proof.signature,
      });
      intent = {
        to: getAddress(ownedResolver),
        purpose: "publish-records",
        data: encodeFunctionData({
          abi: setters,
          functionName: "multicall",
          args: [
            [
              ...calls.standard,
              ...(oldPreference === "0x" ? calls.data : calls.data.slice(0, 2)),
            ],
          ],
        }),
      };
    }
    const call = {
      to: intent.to,
      data: intent.data,
      account: signer.address,
      value: 0n,
    };
    await ens.client.call(call);
    const [estimate, fees, nonce] = await Promise.all([
      ens.client.estimateGas(call),
      ens.client.estimateFeesPerGas(),
      ens.client.getTransactionCount({
        address: signer.address,
        blockTag: "pending",
      }),
    ]);
    const gas = (estimate * 125n) / 100n + 20000n;
    if (gas > 4_000_000n || fees.maxFeePerGas > 20_000_000n)
      throw Error("Sepolia gas budget exceeded");
    if (
      (await ens.client.getBalance({ address: signer.address })) <
      gas * fees.maxFeePerGas
    )
      throw Error("Scoped operator needs test ETH");
    const raw = await signer.signTransaction({
      chainId: 11155111,
      type: "eip1559",
      to: intent.to,
      data: intent.data,
      value: 0n,
      gas,
      nonce,
      ...fees,
    });
    this.store.stage({
      name,
      expiresAt: proof.expiresAt,
      attempted: false,
      account: e.account,
      raw,
      hash: keccak256(raw),
      purpose: intent.purpose,
      to: intent.to,
    });
    await this.ctx.storage.setAlarm(Date.now() + 1000);
  }
}
function publicReason(s: string) {
  const reasons = [
    "Parent needs a linked ENSv2 subregistry",
    "Parent differs from confirmed Hedera edge",
    "Nested name unavailable or owned by another account",
    "Conflicting existing identity records",
    "Invalid consent encoding or validity window",
    "Invalid operating account consent",
    "Resolver requires its owner's scoped permission",
    "Sepolia gas budget exceeded",
    "Scoped operator needs test ETH",
    "Invalid scoped signing configuration",
  ];
  return (
    reasons.find((r) => s.includes(r)) ??
    "Could not verify or simulate the name operation; retry scheduled"
  );
}
