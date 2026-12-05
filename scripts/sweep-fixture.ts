// Recover only disposable HBAR from the eight dedicated public branch signers after default.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  Contract,
  HDNodeWallet,
  JsonRpcProvider,
  Transaction,
  Wallet,
} from "ethers";
import { heirloanAbi } from "../web/generated/heirloan";
import {
  check,
  existing,
  FixtureTransactions,
  TINY,
  verifyFixtureRoot,
} from "./fixture-transactions";
import { feeCeilings } from "./fixture-budget";
import { scheduledEvidence } from "./schedule-evidence";
const product = "0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19";
const seed = "0x27948195325941D2Cb528c075338335EdF02c79C";
export function disposable(balance: bigint, feeCap: bigint) {
  return balance > feeCap ? ((balance - feeCap) / TINY) * TINY : 0n;
}
async function main() {
  const home = process.env.HEIRLOAN_FIXTURE_HOME;
  check(home, "Set canonical fixture home");
  const base = resolve(home),
    dir = join(base, ".env-conservation", "public-" + product.toLowerCase());
  const proof = await existing<{
    target: string;
    fixture: string;
    loanId: string;
    attestationDigest: string;
  }>(join(dir, "default-evidence.json"));
  check(
    proof?.fixture === "public-depth-eight" &&
      proof.target === product &&
      /^[1-9]\d*$/.test(proof.loanId),
    "Missing public fixture default evidence",
  );
  const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
    batchMaxCount: 1,
  });
  try {
    check((await rpc.getNetwork()).chainId === 296n, "Wrong fixture network");
    const root = await Wallet.fromEncryptedJson(
      await readFile(join(base, ".env-conservation", "children.json"), "utf8"),
      await readFile(join(base, ".env-s4-buyer", "password"), "utf8"),
    );
    check(root instanceof HDNodeWallet, "Wrong fixture wallet");
    verifyFixtureRoot(root);
    const id = BigInt(proof.loanId),
      l = await new Contract(product, heirloanAbi, rpc)
        .getFunction("loan")
        .staticCall(id);
    check(
      l.status === 3n &&
        l.borrower === root.deriveChild(27).address &&
        l.principal === 1n,
      "Unverified public default",
    );
    const e = await scheduledEvidence(
      product,
      l.payer,
      l.schedule,
      id,
      600000n,
    );
    check(
      e.status === "confirmed" && e.hash.digest === proof.attestationDigest,
      "Unconfirmed native callback",
    );
    const tx = new FixtureTransactions(
      rpc,
      dir,
      process.argv.includes("--broadcast-testnet"),
    );
    for (let i = 20; i < 28; i++) {
      const actor = root.deriveChild(i),
        key = "recover-" + i,
        prior = await existing<{ raw: string }>(join(dir, key + ".json"));
      const value = prior
        ? Transaction.from(prior.raw).value
        : disposable(await rpc.getBalance(actor.address), feeCeilings.topup);
      if (value === 0n) continue;
      console.log(
        JSON.stringify({
          from: actor.address,
          to: seed,
          valueTinybars: String(value / TINY),
        }),
      );
      await tx.send(key, actor, seed, "0x", value, feeCeilings.topup);
    }
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
