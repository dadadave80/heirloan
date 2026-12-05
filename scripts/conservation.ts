// The twenty consented fixture accounts share capacity already owned by the in-house sponsor.
import {
  FixtureTransactions,
  existing,
  record,
  verifyFixtureRoot,
  currentIntent,
  paddedGas,
} from "./fixture-transactions";
import { admit, feeCeilings } from "./fixture-budget";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  Contract,
  HDNodeWallet,
  Interface,
  JsonRpcProvider,
  Wallet,
  id,
  Transaction,
  ZeroAddress,
} from "ethers";
import { deployment, heirloanAbi } from "../web/generated/heirloan";

const count = 20,
  allocation = 100n,
  chainId = 296;
const sponsorAddress = "0x81529584971717651fF63780c13287a8dC49873a";
const seed = "0x27948195325941D2Cb528c075338335EdF02c79C";
const base = resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? ".");
const dir = join(base, ".env-conservation");
const abi = new Interface(heirloanAbi);
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
async function sponsorshipData(
  child: HDNodeWallet,
  diamond: string,
  expiry: number,
) {
  const app = id("Heirloan conservation v1:" + diamond + ":" + child.address);
  const consent = await child.signTypedData(
    { name: "Heirloan", version: "1", chainId, verifyingContract: diamond },
    {
      Sponsorship: [
        { name: "sponsor", type: "address" },
        { name: "child", type: "address" },
        { name: "applicationId", type: "bytes32" },
        { name: "expiry", type: "uint64" },
      ],
    },
    {
      sponsor: sponsorAddress,
      child: child.address,
      applicationId: app,
      expiry,
    },
  );
  const data = abi.encodeFunctionData("sponsor", [
    child.address,
    allocation,
    app,
    expiry,
    consent,
  ]);
  return { data, app };
}
async function batchExpiry(
  dir: string,
  key: string,
  now: number,
  write: boolean,
) {
  for (let version = 0; ; version++) {
    const name = key + "-terms" + (version === 0 ? "" : "-" + version);
    const saved = await existing<{ expiry: number }>(join(dir, name + ".json"));
    if (saved) {
      if (saved.expiry > now) return saved.expiry;
      continue;
    }
    const proposed = { expiry: now + 7 * 86400 };
    return write ? (await record(dir, name, proposed)).expiry : proposed.expiry;
  }
}
export function combinedOperatingFees(
  estimates: readonly bigint[],
  price: bigint,
) {
  check(
    estimates.length > 0 && estimates.length <= 20,
    "Invalid remaining operation count",
  );
  let baseCost = 0n,
    oneMargin = 0n;
  for (const gas of estimates) {
    const quote = paddedGas(gas, price) * price;
    check(
      quote <= feeCeilings.conservation,
      "Conservation step exceeds its approved fee ceiling",
    );
    baseCost += gas * price;
    const margin = quote - gas * price;
    if (margin > oneMargin) oneMargin = margin;
  }
  return baseCost + oneMargin;
}
export async function remainingConservation(
  rpc: JsonRpcProvider,
  root: HDNodeWallet,
  diamond: string,
  runDir: string,
  requestedStep: string,
  price: bigint,
  write: boolean,
) {
  verifyFixtureRoot(root);
  const latest = await rpc.getBlock("latest");
  check(latest, "Missing chain tip");
  const product = new Contract(diamond, abi, rpc);
  const first = Number(requestedStep.replace(/^child-/, ""));
  check(
    Number.isInteger(first) && first >= 0 && first < count,
    "Invalid first batch index",
  );
  const sponsor = await product
    .getFunction("account")
    .staticCall(sponsorAddress, { blockTag: latest.number });
  check(
    sponsor.parent === seed &&
      sponsor.activeLoan === 0n &&
      sponsor.limit - sponsor.debt >= BigInt(count - first) * allocation,
    "Insufficient remaining sponsorship capacity",
  );
  const nonce = await rpc.getTransactionCount(sponsorAddress, "latest");
  check(
    nonce === (await rpc.getTransactionCount(sponsorAddress, "pending")),
    "Sponsor has a pending transaction",
  );
  const steps: { index: number; gas: string }[] = [];
  const estimates: bigint[] = [];
  for (let i = 0; i < count; i++) {
    const key = "child-" + i,
      child = root.deriveChild(i),
      entry = await currentIntent(runDir, key);
    const position = await product
      .getFunction("account")
      .staticCall(child.address, { blockTag: latest.number });
    if (i < first) {
      check(
        entry &&
          (await rpc.getTransactionReceipt(entry.hash))?.status === 1 &&
          position.parent === sponsorAddress &&
          position.incoming === allocation,
        "Missing preceding confirmed fixture edge",
      );
      continue;
    }
    check(
      !entry && position.parent === ZeroAddress,
      "Unexpected existing or pending remainder operation",
    );
    const { data } = await sponsorshipData(
      child,
      diamond,
      await batchExpiry(runDir, key, latest.timestamp, write),
    );
    const gas = await rpc.estimateGas({
      from: sponsorAddress,
      to: diamond,
      data,
    });
    estimates.push(gas);
    steps.push({ index: i, gas: String(gas) });
  }
  check(
    nonce === (await rpc.getTransactionCount(sponsorAddress, "pending")),
    "Sponsor changed during batch quote",
  );
  const balance = await rpc.getBalance(sponsorAddress),
    required = combinedOperatingFees(estimates, price);
  return {
    steps,
    requiredWei: String(required),
    balanceWei: String(balance),
    priceWei: String(price),
    block: latest.number,
    sponsorNonce: nonce,
  };
}
async function main() {
  check(deployment?.chainId === chainId, "Expected product on Hedera testnet");
  const diamond = deployment.diamond;
  const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
    batchMaxCount: 1,
  });
  check((await rpc.getNetwork()).chainId === 296n, "Wrong network");
  const product = new Contract(diamond, abi, rpc);
  const account = (who: string, blockTag: number | string = "latest") =>
    product.getFunction("account").staticCall(who, { blockTag });
  const parent = await account(sponsorAddress);
  check(
    parent.parent === seed && parent.activeLoan === 0n,
    "Expected idle in-house sponsor",
  );
  const buyer = join(base, ".env-s4-buyer");
  const password = await readFile(join(buyer, "password"), "utf8");
  const signer = await Wallet.fromEncryptedJson(
    await readFile(join(buyer, "buyer.json"), "utf8"),
    password,
  );
  check(signer.address === sponsorAddress, "Unexpected fixture sponsor");
  const rootFile = join(dir, "children.json");
  const root = await Wallet.fromEncryptedJson(
    await readFile(rootFile, "utf8"),
    password,
  );
  check(
    root instanceof HDNodeWallet,
    "Missing encrypted fixture derivation path",
  );
  verifyFixtureRoot(root);
  const children = Array.from({ length: count }, (_, i) => root.deriveChild(i));
  const apply = process.argv.includes("--broadcast-testnet");
  const runDir = join(dir, "conservation-" + diamond.toLowerCase());
  check(
    diamond === "0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19",
    "Unexpected public product",
  );
  await admit("conservation", rpc, base, runDir, apply);
  const tx = new FixtureTransactions(rpc, runDir, apply);
  const baseline = await existing<{
    block: number;
    limit: string;
    seed: string;
  }>(join(runDir, "baseline.json"));
  const block = baseline?.block ?? (await rpc.getBlockNumber());
  const snapshot = await account(sponsorAddress, block);
  const initial = baseline ?? {
    block,
    limit: String(snapshot.limit),
    seed: String((await account(seed, block)).limit),
  };
  if (!baseline) {
    check(
      snapshot.limit - snapshot.debt >= BigInt(count) * allocation,
      "Insufficient sponsor capacity",
    );
    for (const w of children)
      check(
        (await account(w.address, block)).parent ===
          "0x0000000000000000000000000000000000000000",
        "Unjournaled pre-existing child",
      );
    if (apply) await record(runDir, "baseline", initial);
  }
  const receipts: {
    child: string;
    hash: string;
    block: number;
    gas: string;
  }[] = [];
  for (const [index, child] of children.entries()) {
    const entry = await currentIntent(runDir, "child-" + index);
    const expiry = entry
      ? Number(
          abi.decodeFunctionData(
            "sponsor",
            Transaction.from(entry.raw).data,
          )[3],
        )
      : await batchExpiry(
          runDir,
          "child-" + index,
          (await rpc.getBlock("latest"))!.timestamp,
          false,
        );
    const { data, app } = await sponsorshipData(child, diamond, expiry);
    const receipt = await tx.send(
      "child-" + index,
      signer,
      diamond,
      data,
      0n,
      feeCeilings.conservation,
    );
    if (!receipt) continue;
    const edge = receipt.logs
      .filter((l) => l.address === diamond)
      .map((l) => abi.parseLog(l))
      .find((e) => e?.name === "DelegationChanged");
    check(
      edge?.args.applicationId === app &&
        edge.args.parent === sponsorAddress &&
        edge.args.child === child.address &&
        edge.args.oldAmount === 0n &&
        edge.args.newAmount === allocation,
      "Incorrect delegation event",
    );
    const state = await account(child.address, receipt.blockNumber);
    check(
      state.parent === sponsorAddress && state.limit === allocation,
      "Child capacity did not match",
    );
    const current = await account(sponsorAddress, receipt.blockNumber);
    check(
      current.limit + BigInt(index + 1) * allocation === BigInt(initial.limit),
      "Sponsor and child credit do not conserve",
    );
    check(
      (await account(seed, receipt.blockNumber)).limit ===
        (await account(seed, receipt.blockNumber - 1)).limit,
      "Root limit changed",
    );
    receipts.push({
      child: child.address,
      hash: receipt.hash,
      block: receipt.blockNumber,
      gas: String(receipt.gasUsed),
    });
    console.log(
      JSON.stringify({
        index,
        child: child.address,
        hash: receipt.hash,
        block: receipt.blockNumber,
        gas: String(receipt.gasUsed),
        sponsorLimit: String(current.limit),
        allocated: String(BigInt(index + 1) * allocation),
      }),
    );
  }
  if (receipts.length === count) {
    const last = receipts[count - 1]!.block;
    let combined = 0n;
    for (const child of children) {
      const node = await account(child.address, last);
      check(
        node.parent === sponsorAddress &&
          node.depth === 2n &&
          node.incoming === allocation &&
          node.outgoing === 0n &&
          node.debt === 0n &&
          node.limit === allocation,
        "Unexpected snapshot of a fixture child",
      );
      combined += node.limit;
    }
    const sponsor = await account(sponsorAddress, last),
      root = await account(seed, last);
    check(
      sponsor.limit + combined === BigInt(initial.limit),
      "Final aggregate conservation mismatch",
    );
    const report = {
      diamond,
      seed,
      sponsor: sponsorAddress,
      initial,
      beforeBlock: block,
      afterBlock: last,
      aggregateChildCredit: String(combined),
      sponsorLimit: String(sponsor.limit),
      seedLimit: String(root.limit),
      count,
      receipts,
    };
    await record(runDir, "evidence", report);
    console.log(JSON.stringify(report));
  }
  await rpc.destroy();
}
if (import.meta.main) await main();
