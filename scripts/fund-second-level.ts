// One explicitly approved testnet funding transaction to the stage-3 child; no contract selector or admin role.
import { JsonRpcProvider, Transaction, keccak256 } from "ethers";
import { join, resolve } from "node:path";
import {
  existing,
  record,
  paddedGas,
  check,
  TINY,
} from "./fixture-transactions";
import { child, grantCapTinybars, stageKeys } from "./second-level-loan";
const funder = "0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd",
  rpcUrl = "https://testnet.hashio.io/api";
export function withinStageGrant(value: bigint, fee: bigint) {
  check(
    value > 0n && fee >= 0n && value + fee <= grantCapTinybars * TINY,
    "Stage-3 transfer and maximum fee exceed 15 HBAR",
  );
}
async function main() {
  const [mode, amount] = process.argv.slice(2);
  check(
    mode === "--quote" || mode === "--execute-approved",
    "Select --quote or --execute-approved",
  );
  check(
    amount && /^[1-9]\d{0,10}$/.test(amount),
    "Supply the child grant in integer tinybars",
  );
  const value = BigInt(amount) * TINY;
  const dir = join(
    resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? "."),
    ".env-second-level",
  );
  const rpc = new JsonRpcProvider(rpcUrl, undefined, { batchMaxCount: 1 });
  check((await rpc.getNetwork()).chainId === 296n, "Wrong network");
  let intent = await existing<{ raw: string; hash: string }>(
    join(dir, "grant-native.json"),
  );
  if (mode === "--execute-approved") {
    await stageKeys(resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? "."));
    const r = await fetch(
      "https://testnet.mirrornode.hedera.com/api/v1/accounts/" +
        funder +
        "?transactions=false",
      { redirect: "error", signal: AbortSignal.timeout(12000) },
    );
    check(r.ok, "Unable to confirm funding identity");
    const a = (await r.json()) as {
      account: string;
      evm_address: string;
      deleted: boolean;
    };
    check(
      a.account === "0.0.10499114" &&
        a.evm_address?.toLowerCase() === funder.toLowerCase() &&
        !a.deleted,
      "Funding alias does not resolve to hbar1",
    );
  }
  if (!intent) {
    const url =
      "https://testnet.mirrornode.hedera.com/api/v1/accounts/" +
      child +
      "?transactions=false";
    const observed = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    check(
      observed.status === 404,
      "Child already exists; reconcile its original grant, never issue a replacement",
    );
    check(
      (await rpc.getBalance(child)) === 0n &&
        (await rpc.getTransactionCount(child, "pending")) === 0,
      "Child has existing EVM state; recover its original grant",
    );
    const price = (await rpc.getFeeData()).gasPrice;
    check(price, "No testnet fee quote");
    const gas = paddedGas(
      await rpc.estimateGas({ from: funder, to: child, value }),
      price,
    );
    withinStageGrant(value, gas * price);
    console.log(
      JSON.stringify({
        alias: child,
        fundingTinybars: amount,
        maxFeeWei: String(gas * price),
        capTinybars: String(grantCapTinybars),
      }),
    );
    if (mode === "--quote") return;
    const proc = Bun.spawn(
      [
        "cast",
        "mktx",
        child,
        "--value",
        String(value),
        "--account",
        "hbar1",
        "--from",
        funder,
        "--chain",
        "296",
        "--rpc-url",
        rpcUrl,
        "--legacy",
        "--gas-price",
        String(price),
        "--gas-limit",
        String(gas),
        "--nonce",
        String(await rpc.getTransactionCount(funder, "pending")),
      ],
      { stdin: "inherit", stdout: "pipe", stderr: "inherit" },
    );
    const raw = (await new Response(proc.stdout).text()).trim();
    check((await proc.exited) === 0, "Funding signature unavailable");
    intent = await record(dir, "grant-native", { raw, hash: keccak256(raw) });
  }
  const signed = Transaction.from(intent.raw);
  check(
    signed.type === 0 &&
      signed.chainId === 296n &&
      signed.from === funder &&
      signed.to === child &&
      signed.data === "0x" &&
      signed.value === value &&
      signed.hash === intent.hash &&
      signed.gasPrice,
    "Saved funding intent differs",
  );
  withinStageGrant(value, signed.gasLimit * signed.gasPrice);
  console.log(
    JSON.stringify({
      recordedHash: intent.hash,
      recipient: child,
      tinybars: amount,
    }),
  );
  if (mode !== "--execute-approved") return;
  let r = await rpc.getTransactionReceipt(intent.hash);
  if (!r) {
    if (!(await rpc.getTransaction(intent.hash)))
      await rpc.broadcastTransaction(intent.raw);
    r = await rpc.waitForTransaction(intent.hash, 1, 90000);
  }
  check(r?.status === 1, "Funding receipt not yet confirmed");
  const res = await fetch(
    "https://testnet.mirrornode.hedera.com/api/v1/contracts/results/" +
      intent.hash,
    { redirect: "error" },
  );
  check(
    res.ok,
    "Funding confirmed; native receipt is awaiting Mirror indexing",
  );
  const { timestamp, hash, result } = (await res.json()) as {
    timestamp: string;
    hash: string;
    result: string;
  };
  check(
    hash?.toLowerCase() === intent.hash.toLowerCase() && result === "SUCCESS",
    "Mirror EVM funding result mismatch",
  );
  const q = await fetch(
    "https://testnet.mirrornode.hedera.com/api/v1/transactions?timestamp=" +
      timestamp,
    { redirect: "error" },
  );
  check(q.ok, "Native funding transaction unavailable");
  const data = (await q.json()) as {
    transactions: {
      nonce: number;
      result: string;
      consensus_timestamp: string;
      transaction_id: string;
      charged_tx_fee: number;
    }[];
  };
  const tx = data.transactions.find(
    (t) =>
      t.nonce === 0 &&
      t.result === "SUCCESS" &&
      t.consensus_timestamp === timestamp,
  );
  check(tx, "Could not match native grant receipt");
  withinStageGrant(value, BigInt(tx.charged_tx_fee) * TINY);
  const report = {
    tx: tx.transaction_id,
    timestamp,
    feeTinybars: tx.charged_tx_fee,
    child,
    amount,
  };
  await record(dir, "grant-receipt", report);
  console.log(JSON.stringify(report));
}
if (import.meta.main)
  main().catch((e) => {
    const m = e instanceof Error ? e.message : "";
    console.error(
      m.length < 180 && !/0x[0-9a-f]{66}|payload/i.test(m)
        ? m
        : "Funding request failed; reconcile the stored intent.",
    );
    process.exitCode = 1;
  });
