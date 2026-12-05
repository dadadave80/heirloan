import { join } from "node:path";
import { Interface, getAddress, id } from "ethers";
import { heirloanAbi, deployment } from "../web/generated/heirloan";
import { book } from "../agent/src/books";
import { check } from "./fixture-transactions";
import { publishVerified } from "./publish-verified-books";
const mirror = "https://testnet.mirrornode.hedera.com/api/v1";
const diamond = getAddress(deployment!.diamond),
  sponsor = getAddress("0x81529584971717651ff63780c13287a8dc49873a"),
  nativeSponsor = "0.0.11736454";
const abi = new Interface(heirloanAbi);
type MirrorResult = {
  hash: string;
  result: string;
  timestamp: string;
  block_number: number;
  from: string;
  to: string;
  function_parameters: string;
  logs: { address: string; data: string; topics: string[] }[];
};
type Native = {
  name: string;
  result: string;
  nonce: number;
  transaction_id: string;
  consensus_timestamp: string;
  charged_tx_fee: number;
  transfers: { account: string; amount: number }[];
  token_transfers: unknown[];
};
async function get<T>(path: string): Promise<T> {
  const r = await fetch(mirror + path, {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  check(r.ok, "Mirror evidence unavailable " + r.status + " " + path);
  return (await r.json()) as T;
}
export function verifyConservation(
  hash: string,
  r: MirrorResult,
  group: Native[],
  alias: string,
) {
  check(
    /^0x[0-9a-f]{64}$/.test(hash) &&
      r.hash.toLowerCase() === hash &&
      r.result === "SUCCESS" &&
      getAddress(r.to) === diamond,
    "Unexpected conservation transaction",
  );
  check(
    getAddress(alias) === sponsor &&
      [
        sponsor.toLowerCase(),
        "0x" + BigInt(11736454).toString(16).padStart(40, "0"),
      ].includes(r.from.toLowerCase()),
    "Conservation signer differs",
  );
  const call = abi.parseTransaction({ data: r.function_parameters });
  const events = r.logs.filter(
    (l) =>
      getAddress(l.address) === diamond &&
      l.topics[0] === abi.getEvent("DelegationChanged")!.topicHash,
  );
  check(
    call?.name === "sponsor" && events.length === 1,
    "Missing unique conservation event",
  );
  const e = abi.parseLog(events[0]!)!.args,
    child = getAddress(call.args[0]);
  const app = id("Heirloan conservation v1:" + diamond + ":" + child);
  check(
    e.parent === sponsor &&
      e.child === child &&
      e.applicationId === app &&
      e.oldAmount === 0n &&
      e.newAmount === 100n &&
      call.args[1] === 100n &&
      call.args[2] === app,
    "Conservation allocation differs",
  );
  const parents = group.filter(
    (n) =>
      n.consensus_timestamp === r.timestamp &&
      n.nonce === 0 &&
      n.name === "ETHEREUMTRANSACTION" &&
      n.result === "SUCCESS",
  );
  check(parents.length === 1, "Missing unique native parent receipt");
  const n = parents[0]!,
    fee = n.charged_tx_fee;
  check(
    Number.isSafeInteger(fee) &&
      fee > 0 &&
      group.every(
        (t) =>
          t.transaction_id === n.transaction_id &&
          t.token_transfers.length === 0 &&
          (t === n || t.charged_tx_fee === 0),
      ) &&
      n.transfers
        .filter((t) => t.account === nativeSponsor)
        .reduce((v, t) => v + t.amount, 0) === -fee,
    "Sponsor expense differs from native debit",
  );
  return {
    hash,
    child,
    block: r.block_number,
    book: book(
      "network",
      {
        timestamp: r.timestamp,
        transactionId: n.transaction_id,
        nonce: 0,
        payer: nativeSponsor,
        seller: "network",
        amount: fee,
        counterparty: "in-house",
      },
      { applicationId: app },
    ),
  };
}
export async function conservationBooks(hashes: string[]) {
  check(
    hashes.length > 0 &&
      hashes.length <= 20 &&
      new Set(hashes).size === hashes.length,
    "Expected 1–20 unique conservation receipts",
  );
  const owner = await get<{
    account: string;
    evm_address: string;
    deleted: boolean;
  }>("/accounts/" + nativeSponsor + "?transactions=false");
  check(
    owner.account === nativeSponsor && !owner.deleted,
    "Missing sponsor account",
  );
  const seen = new Set<string>(),
    verified = [];
  for (const hash of hashes) {
    check(/^0x[0-9a-f]{64}$/.test(hash), "Invalid conservation hash");
    const r = await get<MirrorResult>("/contracts/results/" + hash);
    const { transactions } = await get<{ transactions: Native[] }>(
      "/transactions?timestamp=" + r.timestamp,
    );
    const parent = transactions.find(
      (n) => n.nonce === 0 && n.consensus_timestamp === r.timestamp,
    );
    check(
      parent && /^0\.0\.[1-9]\d*-\d+-\d{9}$/.test(parent.transaction_id),
      "Unknown native transaction",
    );
    const group = await get<{ transactions: Native[] }>(
      "/transactions/" + parent.transaction_id,
    );
    const item = verifyConservation(
      hash,
      r,
      group.transactions,
      owner.evm_address,
    );
    check(!seen.has(item.child), "Duplicate conservation child");
    seen.add(item.child);
    verified.push(item);
  }
  return verified;
}
if (import.meta.main) {
  const mode = process.argv[2];
  check(
    mode === "--verify" || mode === "--testnet",
    "Use --verify or --testnet followed by confirmed public EVM hashes",
  );
  const verified = await conservationBooks(process.argv.slice(3));
  console.log(
    JSON.stringify({
      fixture: "public-conservation",
      count: verified.length,
      checked: verified.map(({ hash, child, block, book }) => ({
        hash,
        child,
        block,
        tinybars: book.body.amount,
      })),
      totalTinybars: verified.reduce((s, v) => s + v.book.body.amount, 0),
    }),
  );
  await publishVerified(
    verified.map((v) => v.book),
    mode,
    (home) => join(home, ".env-conservation", "hcs", "public-conservation"),
    false,
    true,
  );
}
