import type { Address } from "viem";
import { readAgentIdentity } from "./live";

export const seedName = "seed.heirloan.eth";
const approvedOrigin = "https://agent.heirloan.workers.dev";
const mirror = "https://testnet.mirrornode.hedera.com";
const fields = [
  "name",
  "account",
  "principal",
  "termSeconds",
  "nonce",
  "expiry",
  "id",
  "consent",
];
type Metadata = {
  v: number;
  name: string;
  network: string;
  chainId: number;
  asset: string;
  decimals: number;
  amount: string;
  payTo: string;
  method: string;
  apply: string;
  status: string;
  fields: string[];
};
type Load = (url: string) => Promise<unknown>;
const load: Load = async (url) => {
  const response = await fetch(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error("Service discovery is temporarily unavailable");
  return response.json();
};

export async function numericAccount(account: Address, get: Load = load) {
  const r = (await get(mirror + "/api/v1/accounts/" + account)) as {
    account: string;
    evm_address: string;
    deleted: boolean;
  };
  if (
    r.deleted !== false ||
    !/^0\.0\.[1-9]\d{0,17}$/.test(r.account) ||
    r.evm_address?.toLowerCase() !== account.toLowerCase()
  )
    throw Error("Hedera Mirror account alias mismatch");
  return r.account;
}

export async function discoverService(
  name = seedName,
  read = readAgentIdentity,
  get: Load = load,
) {
  if (name !== seedName) throw Error("Unknown Heirloan seed name");
  const id = await read(name);
  const url = new URL(id.webEndpoint);
  if (
    url.origin !== approvedOrigin ||
    url.username ||
    url.password ||
    !["/", "/apply"].includes(url.pathname) ||
    url.hash ||
    url.search
  )
    throw Error("Seed has not advertised the approved application service");
  const [document, recipient] = await Promise.all([
    get(url.href),
    numericAccount(id.paymentAddress, get),
  ]);
  const m = document as Metadata;
  if (
    m?.v !== 1 ||
    m.name !== "Heirloan" ||
    m.network !== id.network ||
    m.chainId !== 296 ||
    m.asset !== id.asset ||
    m.decimals !== 6 ||
    m.amount !== "1000" ||
    m.payTo !== recipient ||
    m.method !== "POST" ||
    m.apply !== approvedOrigin + "/apply" ||
    m.status !== approvedOrigin + "/applications/{id}" ||
    !Array.isArray(m.fields) ||
    [...m.fields].sort().join() !== [...fields].sort().join()
  )
    throw Error(
      "Application terms differ from the verified seed or testnet payment policy",
    );
  return { identity: id, metadata: m };
}
