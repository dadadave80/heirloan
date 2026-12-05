// Each recorded raw transaction is held in the operator's private, gitignored journal.
import { link, mkdir, open, readFile, unlink } from "node:fs/promises";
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
    let pending = await existing<Pending>(join(this.dir, key + ".json"));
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
        balance >= needed,
        "Top up only the printed measured shortfall for " +
          signer.address +
          "; retry the same step",
      );
      const raw = await signer.signTransaction({
        chainId: 296,
        type: 0,
        to,
        data,
        value,
        gasPrice: price,
        gasLimit,
        nonce: await this.rpc.getTransactionCount(signer.address, "pending"),
      });
      pending = await record(this.dir, key, { raw, hash: keccak256(raw) });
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
    if (!receipt) {
      if (boundDrawGas && !(await this.rpc.getTransaction(pending.hash))) {
        const [currentBalance, currentFee] = await Promise.all([
          this.rpc.getBalance(signer.address),
          this.rpc.getFeeData(),
        ]);
        check(
          currentFee.gasPrice === signed.gasPrice &&
            currentBalance >=
              signed.gasLimit * signed.gasPrice + value + reserveWei,
          "Draw price or available repayment reserve changed",
        );
      }
      if (!(await this.rpc.getTransaction(pending.hash)))
        await this.rpc.broadcastTransaction(pending.raw);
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
