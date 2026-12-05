// Each recorded raw transaction is held in the operator's private, gitignored journal.
import os from "node:os";
import {
  link,
  mkdir,
  open,
  readFile,
  unlink,
  realpath,
  stat,
} from "node:fs/promises";
import { dirname, basename, join } from "node:path";
import {
  Transaction,
  keccak256,
  id,
  getAddress,
  type Wallet,
  type HDNodeWallet,
  type JsonRpcProvider,
  type TransactionReceipt,
} from "ethers";
export type Signer = Wallet | HDNodeWallet;
export function check(test: unknown, message: string): asserts test {
  if (!test) throw Error(message);
}
export function verifyFixtureRoot(root: HDNodeWallet) {
  const addrs = Array.from({ length: 20 }, (_, i) =>
    root.deriveChild(i).address.toLowerCase(),
  );
  check(
    id(addrs.join(",")) ===
      "0x2bde289ddae6db7c856f9f150459a60d2fb5116c94b36aff9c9347543b40191e",
    "Fixture derivation differs from the twenty simulated project accounts",
  );
}
export const HBAR = 10n ** 18n,
  TINY = 10n ** 10n;
export async function existing<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}
export async function record<T>(dir: string, id: string, value: T) {
  check(/^[a-z0-9-]+$/.test(id), "Invalid fixture journal key");
  await mkdir(dir, { mode: 0o700, recursive: true });
  const tmp = join(dir, crypto.randomUUID() + ".tmp"),
    dest = join(dir, id + ".json");
  const handle = await open(tmp, "wx", 0o600);
  try {
    await handle.writeFile(
      JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v)),
    );
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await link(tmp, dest);
    const d = await open(dir, "r");
    try {
      await d.sync();
    } finally {
      await d.close();
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    await unlink(tmp);
  }
  return (await existing<T>(dest))!;
}
export function paddedGas(gas: bigint, price: bigint, maxGas = 4_000_000n) {
  check(
    gas > 0n && gas <= maxGas && price > 0n && price <= 4_000_000_000_000n,
    "Unexpected testnet gas quote",
  );
  return (gas * 5n) / 4n + 30_000n;
}
export function drawGasLimit(
  estimate: bigint,
  price: bigint,
  maximumFee: bigint,
  availableAfterReserve: bigint,
  reserveWei: bigint,
) {
  // The first native repayment used 179,651 gas. The junior sponsor adds a second claimant.
  // Preserve the 0.7 HBAR reserve against 50,000 extra gas plus ordinary padding.
  check(
    paddedGas(179_651n + 50_000n, price) * price <= reserveWei,
    "Price no longer supports the verified repayment reserve",
  );
  const normal = paddedGas(estimate, price);
  const ceiling =
    maximumFee < availableAfterReserve ? maximumFee : availableAfterReserve;
  const affordable = ceiling / price;
  const limit = normal < affordable ? normal : affordable;
  check(
    limit >= (estimate * 115n + 99n) / 100n,
    "Insufficient headroom for the draw plus a 15% gas margin",
  );
  return limit;
}
type Pending = { raw: string; hash: string };
export async function currentStep(dir: string, key: string) {
  check(/^[a-z0-9-]+$/.test(key), "Invalid fixture step");
  let active = key;
  for (let i = 1; ; i++) {
    const prior = await existing<{ retiredHash: string }>(
      join(dir, active + "-retired.json"),
    );
    if (!prior) return active;
    const signed = await existing<Pending>(join(dir, active + ".json"));
    check(
      signed?.hash === prior.retiredHash,
      "Retirement refers to a different journal",
    );
    active = key + "-r" + i;
  }
}
export async function currentIntent(dir: string, key: string) {
  return existing<Pending>(join(dir, (await currentStep(dir, key)) + ".json"));
}
/** Retire only a failed original or a confirmed zero-value, same-nonce self cancellation. */
export async function retireConfirmed(
  rpc: JsonRpcProvider,
  dir: string,
  key: string,
  originalHash: string,
  settledHash: string,
  apply: boolean,
) {
  const active = await currentStep(dir, key);
  const pending = await existing<Pending>(join(dir, active + ".json"));
  check(
    pending?.hash === originalHash && keccak256(pending.raw) === originalHash,
    "Wrong active fixture journal",
  );
  const signed = Transaction.from(pending.raw);
  const [receipt, tx] = await Promise.all([
    rpc.getTransactionReceipt(settledHash),
    rpc.getTransaction(settledHash),
  ]);
  check(
    receipt &&
      tx &&
      tx.chainId === 296n &&
      tx.nonce === signed.nonce &&
      tx.from === signed.from &&
      receipt.from === signed.from,
    "Missing matching final signer nonce",
  );
  check(
    signed.from &&
      (await rpc.getTransactionCount(signed.from, receipt.blockNumber)) >
        signed.nonce,
    "Final record did not consume the original signer nonce",
  );
  const failed = settledHash === originalHash && receipt.status === 0;
  const cancelled =
    settledHash !== originalHash &&
    receipt.status === 1 &&
    tx.from === tx.to &&
    tx.data === "0x" &&
    tx.value === 0n;
  check(
    failed || cancelled,
    "Original already succeeded or nonce consumed by an unrelated transaction",
  );
  const proof = {
    retiredHash: originalHash,
    settledHash,
    block: receipt.blockNumber,
    kind: failed ? "failed" : "cancelled",
  };
  if (apply) {
    const winner = await record(dir, active + "-retired", proof);
    check(
      winner.settledHash === settledHash,
      "Different retirement already recorded",
    );
  }
  return proof;
}
async function nonceRoot() {
  const home = await realpath(os.userInfo().homedir);
  const fixed = join(
    home,
    ".local",
    "state",
    "heirloan",
    "testnet-fixture-nonces",
  );
  await mkdir(fixed, { recursive: true, mode: 0o700 });
  const s = await stat(fixed);
  check(
    (await realpath(fixed)) === fixed &&
      s.isDirectory() &&
      s.uid === os.userInfo().uid &&
      (s.mode & 0o077) === 0,
    "Nonce ledger must be private and owned by the signing user",
  );
  return fixed;
}
export class FixtureTransactions {
  constructor(
    readonly rpc: JsonRpcProvider,
    readonly dir: string,
    readonly broadcast: boolean,
  ) {}
  async send(
    key: string,
    signer: Signer,
    to: string,
    data: string,
    value = 0n,
    maxFeeWei?: bigint,
    reserveWei = 0n,
    boundDrawGas = false,
  ): Promise<TransactionReceipt | null> {
    const active = await currentStep(this.dir, key);
    let pending = await existing<Pending>(join(this.dir, active + ".json"));
    if (!pending) {
      const call = { from: signer.address, to, data, value };
      const est = await this.rpc.estimateGas(call);
      const price = (await this.rpc.getFeeData()).gasPrice;
      check(price, "Gas price unavailable");
      const balance = await this.rpc.getBalance(signer.address);
      if (boundDrawGas)
        check(
          key === "borrow" && reserveWei > 0n && maxFeeWei !== undefined,
          "Bounded draw requires repayment reserve and fee cap",
        );
      const gasLimit = boundDrawGas
          ? drawGasLimit(
              est,
              price,
              maxFeeWei!,
              balance - value - reserveWei,
              reserveWei,
            )
          : paddedGas(est, price, key === "deploy" ? 6_000_000n : 4_000_000n),
        needed = gasLimit * price + value + reserveWei;
      check(
        maxFeeWei === undefined || gasLimit * price <= maxFeeWei,
        "Quoted gas exceeds the stage limit for " + key,
      );
      console.log(
        JSON.stringify({
          step: key,
          from: signer.address,
          to,
          gasEstimate: String(est),
          valueWei: String(value),
          feeBoundWei: String(gasLimit * price),
          shortfallTinybars: String(
            balance < needed ? (needed - balance + TINY - 1n) / TINY : 0n,
          ),
        }),
      );
      if (balance < needed) {
        const request = {
          scope: basename(this.dir),
          step: key,
          from: signer.address,
          to: getAddress(to),
          data,
          value: String(value),
          observedBalance: String(balance),
          requiredWei: String(needed),
        };
        const handle = id(JSON.stringify(request)).slice(2);
        await record(
          join(dirname(this.dir), "funding-requests"),
          handle,
          request,
        );
        console.log(JSON.stringify({ fundingRequest: handle }));
      }
      if (!this.broadcast) return null;
      check(
        process.env.HEIRLOAN_FIXTURE_HOME,
        "Set the canonical fixture home for every signing or relay operation",
      );
      check(
        balance >= needed,
        "Top up only the printed measured shortfall for " +
          signer.address +
          "; retry the same step",
      );
      const nonce = await this.rpc.getTransactionCount(
        signer.address,
        "pending",
      );
      const reservation = await record(
        join(await nonceRoot(), signer.address),
        String(nonce),
        { scope: this.dir, key },
      );
      check(
        reservation.scope === this.dir && reservation.key === key,
        "Another fixture step already reserved this signer nonce. Reconcile it first.",
      );
      const raw = await signer.signTransaction({
        chainId: 296,
        type: 0,
        to,
        data,
        value,
        gasPrice: price,
        gasLimit,
        nonce,
      });
      pending = await record(this.dir, active, { raw, hash: keccak256(raw) });
    }
    const signed = Transaction.from(pending.raw);
    check(
      signed.type === 0 &&
        signed.gasPrice !== null &&
        signed.gasPrice > 0n &&
        signed.chainId === 296n &&
        signed.from === signer.address &&
        signed.to === getAddress(to) &&
        signed.data === data &&
        signed.value === value &&
        signed.hash === pending.hash,
      "Saved fixture transaction differs from intent",
    );
    check(
      maxFeeWei === undefined ||
        signed.gasLimit * (signed.gasPrice ?? 0n) <= maxFeeWei,
      "Recorded gas exceeds the stage limit",
    );
    let receipt = await this.rpc.getTransactionReceipt(pending.hash);
    if (!receipt && !this.broadcast) {
      console.log(JSON.stringify({ step: key, pending: pending.hash }));
      return null;
    }
    if (
      !receipt &&
      (await this.rpc.getTransactionCount(signer.address, "latest")) >
        signed.nonce
    ) {
      receipt = await this.rpc.getTransactionReceipt(pending.hash);
      check(
        receipt,
        "Fixture transaction superseded or not yet indexed; preserve its journal and reconcile signer nonce " +
          signed.nonce,
      );
    }
    if (!receipt) {
      if (!(await this.rpc.getTransaction(pending.hash))) {
        check(
          process.env.HEIRLOAN_FIXTURE_HOME,
          "Set the canonical fixture home for every signing or relay operation",
        );
        if (boundDrawGas) {
          const [currentBalance, currentFee] = await Promise.all([
            this.rpc.getBalance(signer.address),
            this.rpc.getFeeData(),
          ]);
          check(
            currentFee.gasPrice === signed.gasPrice &&
              currentBalance >=
                signed.gasLimit * signed.gasPrice + signed.value + reserveWei,
            "Draw price or available repayment reserve changed",
          );
        } else if (reserveWei > 0n) {
          check(
            (await this.rpc.getBalance(signer.address)) >=
              signed.gasLimit * signed.gasPrice + signed.value + reserveWei,
            "Recorded fixture intent would breach its live signer reserve",
          );
        }
        await this.rpc.broadcastTransaction(pending.raw);
      }
      receipt = await this.rpc.waitForTransaction(pending.hash, 1, 90000);
    }
    check(
      receipt?.status === 1 &&
        receipt.from === signer.address &&
        receipt.to === getAddress(to),
      "Missing or failed fixture receipt: " + pending.hash,
    );
    console.log(
      JSON.stringify({
        step: key,
        hash: receipt.hash,
        block: receipt.blockNumber,
        gasUsed: String(receipt.gasUsed),
        feeWei: String(receipt.fee),
      }),
    );
    return receipt;
  }
}
