import {
  createPublicClient,
  getAddress,
  http,
  isAddress,
  keccak256,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { deployment, heirloanAbi } from "../../../web/generated/heirloan";
import { readAgentIdentity } from "../identity/live";
import {
  DEMO_POLICY,
  calibratedLikelihoods,
  decideUnderwriting,
  type UnderwritingInput,
} from "../underwriting";
import { CALIBRATION } from "../risk/calibration";
import { riskMemo } from "../risk/vendor";
import { estimateWithGroq } from "../groq";
import {
  accountId,
  challenge,
  json,
  paymentHeader,
  reconcile,
  submitPayment,
  unwrap,
  verifyPayment,
} from "./payments";
import { demand, nativeAccount, type Application } from "./application";
import { mirrorId, network, signTransfer, usdc } from "./native";
import { loanHistory } from "./history";
import type { Sql, Row, VendorAttempt } from "./store";

export type Env = {
  HCS_TOPIC_ID?: string;
  PUBLIC_ORIGIN: string;
  SPONSOR_ADDRESS: string;
  APPLICATION_SELLER: string;
  APPLICATION_FEE_UNITS: string;
  HEDERA_RPC_URL?: string;
  SEPOLIA_RPC_URL?: string;
  GROQ_FREE_TIER?: string;
  GROQ_API_KEY?: string;
  RISK_ORIGIN?: string;
  RISK_SELLER?: string;
  RISK_PRICE_UNITS?: string;
  RISK_BUYER_KEY?: Hex;
};
const mirror = "https://testnet.mirrornode.hedera.com";
export type Prepared = {
  input: UnderwritingInput;
  quote: PaymentRequired;
  url: string;
};
export type Identity = { account: Address; payer: string };
export type Services = {
  identity: (name: string) => Promise<Identity>;
  quote: (id: string) => Promise<PaymentRequired>;
  verify: typeof verifyPayment;
  settle: typeof submitPayment;
  reconcile: typeof reconcile;
  prepare: (r: Row) => Promise<Prepared>;
  signRisk: (r: Row<Prepared>) => Promise<VendorAttempt>;
  payRisk: (r: Row, v: VendorAttempt) => Promise<"flag" | "clear" | null>;
};
function origin(value: unknown) {
  if (typeof value !== "string") throw Error("Missing service origin");
  const u = new URL(value);
  if (u.protocol !== "https:" || u.origin !== value)
    throw Error("Expected fixed HTTPS origin");
  return u.origin;
}
export function deploymentConfig(env: Env) {
  if (
    !deployment ||
    deployment.chainId !== 296 ||
    !isAddress(env.SPONSOR_ADDRESS) ||
    getAddress(env.SPONSOR_ADDRESS) === zeroAddress
  )
    throw Error("Testnet product deployment required");
  return {
    diamond: deployment.diamond,
    sponsor: getAddress(env.SPONSOR_ADDRESS),
  };
}
function readiness(env: Env) {
  const c = deploymentConfig(env);
  const site = origin(env.PUBLIC_ORIGIN),
    vendor = origin(env.RISK_ORIGIN);
  if (
    !nativeAccount.test(env.APPLICATION_SELLER) ||
    !nativeAccount.test(env.RISK_SELLER ?? "") ||
    env.RISK_SELLER === env.APPLICATION_SELLER ||
    !/^[1-9]\d{0,5}$/.test(env.APPLICATION_FEE_UNITS)
  )
    throw Error("Configure distinct testnet sellers and fee");
  if (env.GROQ_FREE_TIER !== "verified" || !env.GROQ_API_KEY?.trim())
    throw Error("Verified free provider configuration required");
  if (
    !env.RISK_BUYER_KEY ||
    privateKeyToAccount(env.RISK_BUYER_KEY).address !== c.sponsor
  )
    throw Error("Dedicated sponsor risk signer required");
  const calibration = CALIBRATION;
  if (
    !/^[1-9]\d{0,3}$/.test(env.RISK_PRICE_UNITS ?? "") ||
    Number(env.RISK_PRICE_UNITS) > DEMO_POLICY.maxCheckSpend
  )
    throw Error("Invalid vendor price");
  calibratedLikelihoods(calibration);
  return { c, site, vendor, calibration };
}
export async function readRisk(
  c: ReturnType<typeof deploymentConfig>,
  a: Pick<Application, "account">,
  payer: string,
  env: Pick<Env, "HEDERA_RPC_URL">,
  sql: Sql,
) {
  const tip = await json<{
    blocks: { number: number; timestamp: { to: string } }[];
  }>(mirror + "/api/v1/blocks?limit=1&order=desc");
  const block = tip.blocks[0];
  if (
    !block ||
    !Number.isSafeInteger(block.number) ||
    !/^\d+\.\d{9}$/.test(block.timestamp.to)
  )
    throw Error("Invalid Mirror snapshot");
  const client = createPublicClient({
    chain: hederaTestnet,
    transport: http(env.HEDERA_RPC_URL || "https://testnet.hashio.io/api"),
  });
  if ((await client.getChainId()) !== 296) throw Error("Wrong Hedera chain");
  const params = {
    address: c.diamond,
    abi: heirloanAbi,
    blockNumber: BigInt(block.number),
  } as const;
  const [root, child, limits, history] = await Promise.all([
    client.readContract({
      ...params,
      functionName: "account",
      args: [c.sponsor],
    }),
    client.readContract({
      ...params,
      functionName: "account",
      args: [a.account],
    }),
    client.readContract({ ...params, functionName: "limits" }),
    loanHistory(sql, c.diamond, block.timestamp.to, a.account, c.sponsor),
  ]);
  const units = (x: bigint) =>
    Number(
      x < 0n
        ? 0n
        : x > BigInt(DEMO_POLICY.maxPrincipal)
          ? BigInt(DEMO_POLICY.maxPrincipal)
          : x,
    );
  const eligible =
    child.parent === zeroAddress ||
    child.parent.toLowerCase() === c.sponsor.toLowerCase();
  return {
    snapshot: {
      chainId: 296 as const,
      accountId: payer,
      evmAddress: a.account,
      blockNumber: block.number,
      consensusTimestamp: block.timestamp.to,
      repaid: history.repaid,
      defaulted: history.defaulted,
      active: child.activeLoan === 0n ? 0 : 1,
    },
    risk: {
      freeCredit: units(root.limit - root.debt),
      edgeHeadroom: eligible ? units(limits.edgeCap - child.incoming) : 0,
      dailyRemaining: units(limits.dailyCap - history.gross),
      checkBudget: DEMO_POLICY.maxCheckSpend,
      paused: limits.paused,
    },
  };
}
const subjectOf = (r: Row) => ({
  applicationId: r.application.id,
  name: r.application.name,
  account: r.application.account,
  accountId: r.payer,
});
export function liveServices(
  env: Env,
  sql: Sql,
  vendorFetch: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Services {
  const { c, site, vendor, calibration } = readiness(env);
  return {
    async identity(name) {
      const result = await readAgentIdentity(name, {
        sepoliaRpc: env.SEPOLIA_RPC_URL,
        hederaRpc: env.HEDERA_RPC_URL,
      });
      return {
        account: result.account,
        payer: await accountId(result.account),
      };
    },
    quote: (id) =>
      challenge(
        site,
        id,
        env.APPLICATION_SELLER,
        Number(env.APPLICATION_FEE_UNITS),
      ),
    verify: verifyPayment,
    settle: submitPayment,
    reconcile,
    async prepare(r) {
      const a = r.application;
      const [live, who, riskBuyer, supported] = await Promise.all([
        readRisk(c, a, r.payer, env, sql),
        this.identity(a.name),
        accountId(c.sponsor),
        challenge(site, a.id, env.RISK_SELLER!, 1),
      ]);
      demand(
        who.account === a.account && who.payer === r.payer,
        "Applicant identity changed",
      );
      demand(
        riskBuyer === env.APPLICATION_SELLER && riskBuyer !== env.RISK_SELLER,
        "Unexpected underwriter account",
      );
      const url = vendor + "/risk-check";
      const res = await vendorFetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify(subjectOf(r)),
      });
      if (res.status !== 402) throw Error("Expected vendor's unpaid challenge");
      const subject = subjectOf(r);
      demand(
        ((await res.json()) as { memo?: string }).memo === riskMemo(subject),
        "Risk quote memo mismatch",
      );
      const q = decodePaymentRequiredHeader(
        res.headers.get("PAYMENT-REQUIRED") ?? "",
      );
      const offer = q.accepts[0];
      demand(
        q.x402Version === 2 &&
          q.resource?.url === url &&
          q.accepts.length === 1 &&
          offer?.network === network &&
          offer.asset === usdc &&
          offer.scheme === "exact" &&
          offer.payTo === env.RISK_SELLER &&
          offer.amount === env.RISK_PRICE_UNITS &&
          offer.maxTimeoutSeconds === 120 &&
          /^[1-9]\d{0,5}$/.test(offer.amount) &&
          offer.extra.feePayer === supported.accepts[0]!.extra.feePayer &&
          offer.extra.assetTransferMethod === "cryptoTransfer" &&
          Object.keys(offer.extra).sort().join(",") ===
            "assetTransferMethod,feePayer",
        "Invalid risk vendor terms",
      );
      const prior = await estimateWithGroq(
        { plan: "free", apiKey: env.GROQ_API_KEY! },
        live.snapshot,
        a.termSeconds,
        calibration,
      );
      const now = Math.floor(Date.now() / 1000);
      const quote = {
        id: keccak256(toHex(JSON.stringify([a.id, q]))),
        asset: usdc,
        price: Number(offer.amount),
        expiresAt: now + 120,
      } as const;
      const input: UnderwritingInput = {
        ...live,
        applicationId: a.id,
        calibration,
        prior,
        decisionAt: now,
        principal: a.principal,
        termSeconds: a.termSeconds,
        quote,
      };
      decideUnderwriting(input);
      return { input, quote: q, url };
    },
    async signRisk(r) {
      const p = r.input!;
      demand(
        decideUnderwriting(p.input).action === "buy-check" &&
          p.input.quote.expiresAt > Math.floor(Date.now() / 1000),
        "Risk quote expired or disallowed",
      );
      const terms = p.quote.accepts[0]!;
      const native = {
        payer: env.APPLICATION_SELLER,
        seller: env.RISK_SELLER!,
        feePayer: String(terms.extra.feePayer),
        amount: Number(terms.amount),
        memo: riskMemo(subjectOf(r)),
      };
      const nodes = await json<{ nodes: { node_account_id: string }[] }>(
        mirror + "/api/v1/network/nodes?limit=3",
      );
      const random = crypto.getRandomValues(new Uint32Array(1))[0]!;
      const now = Date.now() - 2000;
      const nanos = (now % 1000) * 1e6 + (random % 1e6);
      const id =
        native.feePayer +
        "@" +
        Math.floor(now / 1000) +
        "." +
        String(nanos).padStart(9, "0");
      const wire = await signTransfer(
        native,
        privateKeyToAccount(env.RISK_BUYER_KEY!),
        nodes.nodes.map((v) => v.node_account_id),
        id,
      );
      const header = paymentHeader(p.quote, wire);
      return {
        ...unwrap(header, p.quote, native.payer, native.memo),
        header,
        url: p.url,
        quote: p.quote,
      };
    },
    async payRisk(r, v) {
      const res = await vendorFetch(v.url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: {
          "content-type": "application/json",
          "PAYMENT-SIGNATURE": v.header,
          "Idempotency-Key": r.application.id,
        },
        body: JSON.stringify(subjectOf(r)),
      });
      if (!res.ok) return null;
      const obs = (await res.json()) as {
        applicationId: string;
        transactionId: string;
        finding: string;
      };
      return obs.applicationId === r.application.id &&
        obs.transactionId === mirrorId(v.id) &&
        (obs.finding === "flag" || obs.finding === "clear")
        ? obs.finding
        : null;
    },
  };
}
