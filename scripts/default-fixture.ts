// Run one bounded fixture on chain 296. The primary product uses a one-base-unit loss.
// The rolling-threshold measurement uses a separately addressed, seed-administered Diamond.
import {
  MIRROR as mirror,
  fields,
  rows,
  text,
  mirrorJson as query,
  logPage,
  scheduledEvidence,
} from "./schedule-evidence";
import { admit, stepPolicy, feeCeilings } from "./fixture-budget";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  Contract,
  HDNodeWallet,
  Interface,
  JsonRpcProvider,
  Wallet,
  Transaction,
  ZeroAddress,
  getAddress,
  id,
  type TransactionReceipt,
} from "ethers";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
import {
  check,
  existing,
  FixtureTransactions,
  verifyFixtureRoot,
  currentIntent,
  record,
  TINY,
  type Signer,
} from "./fixture-transactions";

export const seed = "0x27948195325941D2Cb528c075338335EdF02c79C";
export const publicDiamond = "0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19";
const factoryAddress = "0xB4706aAf35D64Cc2ab9e67daAC1cad94101280a2",
  tokenAddress = "0x0000000000000000000000000000000000068cda";
const iface = new Interface(heirloanAbi);
const factoryAbi = new Interface([
  "function predict(address,bytes32) view returns(address)",
  "function deployStrict((bytes32,uint64,bytes4[])[],(address,uint8,bytes4[])[],address,bytes,bytes32) returns(address)",
]);
const erc20 = new Interface([
  "function balanceOf(address) view returns(uint256)",
  "function approve(address,uint256) returns(bool)",
  "function associate() returns(int64)",
]);
const init = new Interface(["function initializeProduct(address)"]);
const loupe = [
  "function facets() view returns(tuple(address facetAddress,bytes4[] functionSelectors)[])",
];
const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
  batchMaxCount: 1,
});
const base = resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? ".");
const mode = process.argv[2],
  write = process.argv.includes("--broadcast-testnet");
const stringify = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? String(x) : x));
const product = (a: string) => new Contract(a, iface, rpc);
function event(r: TransactionReceipt, addr: string, name: string) {
  for (const l of r.logs) {
    if (l.address !== addr) continue;
    const e = iface.parseLog(l);
    if (e?.name === name) return e.args;
  }
  throw Error("Missing " + name);
}
async function wallet(folder: string, file: string) {
  return Wallet.fromEncryptedJson(
    await readFile(join(base, folder, file), "utf8"),
    await readFile(join(base, folder, "password"), "utf8"),
  );
}
async function facets(addr: string) {
  const v = await new Contract(addr, loupe, rpc)
    .getFunction("facets")
    .staticCall();
  return rows(v)
    .map((f) => {
      const tuple = rows(f);
      return {
        address: getAddress(
          text(tuple[0], /^0x[0-9a-f]{40}$/i, "facet address"),
        ),
        selectors: rows(tuple[1])
          .map((x) => text(x, /^0x[0-9a-f]{8}$/i, "selector"))
          .sort(),
      };
    })
    .sort((a, b) => a.address.localeCompare(b.address));
}
export function expected(
  scope: "public" | "isolated",
  rolling: bigint,
  outstanding: bigint,
) {
  const principal = scope === "public" ? 1n : 50_000n;
  if (scope === "public")
    check(
      rolling + outstanding + principal < 50_000n,
      "Public breaker headroom insufficient",
    );
  return principal;
}
async function publicHeadroom(p: Contract) {
  const tip = await rpc.getBlock("latest");
  check(tip, "Missing chain tip");
  const mirrorTip = fields(
    rows(fields(await query("/blocks?limit=1&order=desc")).blocks)[0],
  );
  const indexed = Number(mirrorTip.number);
  check(
    Number.isSafeInteger(indexed) &&
      indexed > 0 &&
      Math.abs(tip.number - indexed) < 50,
    "Mirror too far behind to verify public loss headroom",
  );
  const stats = await p
    .getFunction("totals")
    .staticCall({ blockTag: tip.number });
  let path: string | null =
    "/contracts/" +
    publicDiamond +
    "/results/logs?limit=100&order=asc&timestamp=gt:" +
    (tip.timestamp - 86400) +
    "&timestamp=lte:" +
    (tip.timestamp + 1) +
    "&topic0=" +
    iface.getEvent("Defaulted")!.topicHash;
  let loss = 0n;
  while (path) {
    const url = new URL(path, mirror + "/");
    check(url.origin === new URL(mirror).origin, "Unexpected Mirror page");
    const q = logPage(
      await query(url.pathname.replace(/^\/api\/v1/, "") + url.search),
    );
    for (const log of q.logs) {
      check(getAddress(log.address) === publicDiamond, "Unrelated log");
      loss += iface.decodeEventLog("Defaulted", log.data, log.topics).principal;
    }
    path = q.next;
  }
  if (indexed < tip.number) {
    const gap = await rpc.getLogs({
      address: publicDiamond,
      topics: [iface.getEvent("Defaulted")!.topicHash],
      fromBlock: indexed + 1,
      toBlock: tip.number,
    });
    // Mirror can advance during the query. Double counting a tip loss is conservative.
    for (const l of gap)
      loss += iface.decodeEventLog("Defaulted", l.data, l.topics).principal;
  }
  check(
    (await p.getFunction("account").staticCall(seed, { blockTag: tip.number }))
      .earned === 0n,
    "Public fixture requires a clean seed earned buffer",
  );
  return expected("public", loss, stats[2]);
}
async function activatedAccount(target: string, actor: string) {
  const res = await fetch(mirror + "/accounts/" + actor, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) {
    const req = {
      scope: "public-" + target.toLowerCase(),
      step: "activate",
      from: actor,
      to: actor,
      data: "0x",
      value: "0",
    };
    const digest = id(JSON.stringify(req)).slice(2);
    await record(
      join(base, ".env-conservation", "funding-requests"),
      digest,
      req,
    );
    console.log(
      stringify({
        fundingRequest: digest,
        activationTinybars: 1,
        recipient: actor,
      }),
    );
    return null;
  }
  check(res.ok, "Fixture Mirror account unavailable");
  const account = fields(await res.json());
  check(
    getAddress(
      text(account.evm_address, /^0x[0-9a-f]{40}$/i, "account alias"),
    ) === actor && account.deleted === false,
    "Unexpected fixture native identity",
  );
  return { account: text(account.account, /^0\.0\.[1-9]\d*$/, "account ID") };
}
async function main() {
  check(mode === "public" || mode === "isolated", "Specify public or isolated");
  check(
    deployment?.diamond === publicDiamond &&
      (await rpc.getNetwork()).chainId === 296n,
    "Unexpected public chain",
  );
  const publicProduct = product(publicDiamond),
    limits = await publicProduct.getFunction("limits").staticCall(),
    [cfg, treasury] = await publicProduct
      .getFunction("scheduleConfig")
      .staticCall();
  check(
    limits.edgeCap === 100000n &&
      limits.dailyCap === 500000n &&
      limits.lossThreshold === 50000n &&
      limits.window === 86400n &&
      cfg.margin === 8n &&
      cfg.gasLimit === 600000n &&
      cfg.reserve === 300000000n &&
      treasury === seed,
    "Live product settings changed",
  );
  const factory = new Contract(factoryAddress, factoryAbi, rpc),
    salt = id("Heirloan isolated breaker fixture v1");
  const isolated = getAddress(
    await factory.getFunction("predict").staticCall(seed, salt),
  );
  check(isolated !== publicDiamond, "Fixture address collision");
  const target = mode === "public" ? publicDiamond : isolated,
    p = product(target),
    usdc = new Contract(tokenAddress, erc20, rpc);
  const dir = join(
    base,
    ".env-conservation",
    mode + "-" + target.toLowerCase(),
  );
  const scope = mode;
  const tx = new FixtureTransactions(rpc, dir, write);
  const seedSigner = await wallet(".env-underwriter", "wallet.json");
  check(seedSigner.address === seed, "Wrong fixture seed");
  const liquid = await usdc.getFunction("balanceOf").staticCall(seed);
  if (write && mode === "isolated" && (await rpc.getCode(isolated)) === "0x")
    check(liquid >= 50000n, "Independent isolated USDC deposit is underfunded");
  await admit(scope, rpc, base, dir, write);
  console.log(
    stringify({
      fixture: mode,
      publicDiamond,
      isolatedDiamond: isolated,
      target,
      seedLiquidUsdc: liquid,
      limits: [...limits],
      schedule: [...cfg],
      seedWei: await rpc.getBalance(seed),
    }),
  );
  const original = await rpc.getTransaction(deployment.transactionHash);
  check(original?.to === factoryAddress, "Missing original factory receipt");
  const cuts = await facets(publicDiamond),
    initAddr = factoryAbi.parseTransaction({ data: original.data })!.args[2];
  check(
    cuts.length === 7 &&
      cuts.reduce((n, f) => n + f.selectors.length, 0) === 60,
    "Unexpected public selector set",
  );
  if (mode === "isolated") {
    const deployData = factoryAbi.encodeFunctionData("deployStrict", [
      [],
      cuts.map((f) => [f.address, 0, f.selectors]),
      initAddr,
      init.encodeFunctionData("initializeProduct", [seed]),
      salt,
    ]);
    if ((await rpc.getCode(isolated)) === "0x") {
      const cost = await rpc.estimateGas({
        from: seed,
        to: factoryAddress,
        data: deployData,
      });
      console.log(
        stringify({
          fixture: "isolated",
          factoryGasEstimate: cost,
          minDepositUsdc: 50000,
          liquidShortfallUsdc: liquid < 50000n ? 50000n - liquid : 0n,
        }),
      );
      if (!write) return;
      check(
        liquid >= 50000n,
        "Independent isolated USDC deposit is underfunded",
      );
      await tx.send(
        "deploy",
        seedSigner,
        factoryAddress,
        deployData,
        0n,
        feeCeilings.deploy,
      );
    }
    check(
      stringify(cuts) === stringify(await facets(isolated)) &&
        (await p
          .getFunction("hasRole")
          .staticCall("0x" + "00".repeat(32), seed)),
      "Isolated routing or admin mismatch",
    );
  }
  async function step(
    key: string,
    w: Signer,
    func: string,
    args: unknown[],
    value = 0n,
  ) {
    return tx.send(
      key,
      w,
      target,
      iface.encodeFunctionData(func, args),
      value,
      stepPolicy(scope, key).fee,
    );
  }
  async function expiry(key: string) {
    const old = await currentIntent(dir, key);
    if (old) {
      const data = Transaction.from(old.raw).data;
      return Number(
        key === "offer"
          ? iface.decodeFunctionData("offer", data)[4]
          : iface.decodeFunctionData("sponsor", data)[3],
      );
    }
    const block = await rpc.getBlock("latest");
    check(block, "Missing chain time");
    return block.timestamp + 7 * 86400;
  }
  if (mode === "isolated") {
    const settings = await p.getFunction("limits").staticCall();
    if (
      settings.edgeCap === 0n &&
      !(await step(
        "limits",
        seedSigner,
        "configureLimits",
        [100000, 500000, 50000, 86400],
      ))
    )
      return;
    if (
      (await p.getFunction("scheduleConfig").staticCall())[0].reserve === 0n &&
      !(await step(
        "schedule",
        seedSigner,
        "configureSchedule",
        [8, 600000, 300000000],
      ))
    )
      return;
    if (
      (await p.getFunction("scheduleConfig").staticCall())[1] === ZeroAddress &&
      !(await step("treasury", seedSigner, "setPremiumTreasury", [seed]))
    )
      return;
    if (
      (await p.getFunction("maxDeposit").staticCall(seed)) === 0n &&
      !(await step("allow-seed", seedSigner, "setSeed", [seed, true]))
    )
      return;
    if (
      !(await existing(join(dir, "deposit.json"))) &&
      (await p.getFunction("account").staticCall(seed)).base === 0n
    ) {
      check(
        (await usdc.getFunction("balanceOf").staticCall(seed)) >= 50000n,
        "Isolated deposit requires separately available test USDC",
      );
    }
    if (
      !(await tx.send(
        "approve",
        seedSigner,
        tokenAddress,
        erc20.encodeFunctionData("approve", [isolated, 50000]),
        0n,
        feeCeilings.approve,
      ))
    )
      return;
    if (!(await step("deposit", seedSigner, "deposit", [50000, seed]))) return;
    const il = await p.getFunction("limits").staticCall(),
      [ic, it] = await p.getFunction("scheduleConfig").staticCall();
    check(
      il.edgeCap === limits.edgeCap &&
        il.dailyCap === limits.dailyCap &&
        il.lossThreshold === limits.lossThreshold &&
        il.window === limits.window &&
        ic.margin === cfg.margin &&
        ic.gasLimit === cfg.gasLimit &&
        ic.reserve === cfg.reserve &&
        it === seed,
      "Fixture settings mismatch",
    );
  }
  let parent: Signer = seedSigner,
    leaf: Signer = seedSigner;
  const path = [seed];
  let lastApp = id("Heirloan isolated default v1:" + isolated);
  const loanFile = await currentIntent(dir, "borrow");
  if (mode === "public") {
    if (!loanFile) {
      check(!limits.paused, "Public product is paused");
      await publicHeadroom(p);
    }
    const secret = await readFile(
      join(base, ".env-s4-buyer", "password"),
      "utf8",
    );
    const root = await Wallet.fromEncryptedJson(
      await readFile(join(base, ".env-conservation", "children.json"), "utf8"),
      secret,
    );
    check(root instanceof HDNodeWallet, "Missing fixture path");
    verifyFixtureRoot(root);
    for (let i = 0; i < 8; i++) {
      parent = leaf;
      leaf = root.deriveChild(20 + i);
      path.push(leaf.address);
      const key = "edge-" + (i + 1);
      if (
        i > 0 &&
        !(await currentIntent(dir, key)) &&
        !(await activatedAccount(target, parent.address))
      )
        return;
      lastApp = id(
        "Heirloan public depth fixture v1:" + target + ":" + leaf.address,
      );
      const existingEdge = await p
        .getFunction("account")
        .staticCall(leaf.address);
      if (!(await currentIntent(dir, key)))
        check(
          existingEdge.parent === ZeroAddress &&
            existingEdge.earned === 0n &&
            existingEdge.debt === 0n,
          "Nonempty depth fixture account",
        );
      const until = await expiry(key);
      const signature = await leaf.signTypedData(
        {
          name: "Heirloan",
          version: "1",
          chainId: 296,
          verifyingContract: target,
        },
        {
          Sponsorship: [
            { name: "sponsor", type: "address" },
            { name: "child", type: "address" },
            { name: "applicationId", type: "bytes32" },
            { name: "expiry", type: "uint64" },
          ],
        },
        {
          sponsor: parent.address,
          child: leaf.address,
          applicationId: lastApp,
          expiry: until,
        },
      );
      if (
        !(await step(key, parent, "sponsor", [
          leaf.address,
          2,
          lastApp,
          until,
          signature,
        ]))
      )
        return;
      const edge = await p.getFunction("account").staticCall(leaf.address);
      check(
        edge.parent === parent.address && edge.depth === BigInt(i + 1),
        "Wrong fixture lineage",
      );
    }
  }
  const principal = mode === "public" ? 1n : 50000n;
  const offer = await step("offer", parent, "offer", [
    leaf.address,
    principal,
    120,
    1,
    await expiry("offer"),
    lastApp,
  ]);
  if (!offer) return;
  const offerId = event(offer, target, "Offered").offerId;
  if (
    !(await step(
      "fund",
      seedSigner,
      "fundSchedule",
      [offerId],
      cfg.reserve * TINY,
    ))
  )
    return;
  if (mode === "public") {
    const account = await activatedAccount(target, leaf.address);
    if (!account) return;
    const t = await query(
      "/accounts/" + account.account + "/tokens?token.id=0.0.429274",
    );
    if (
      !rows(fields(t).tokens).some(
        (value) => fields(value).token_id === "0.0.429274",
      ) &&
      !(await tx.send(
        "associate",
        leaf,
        tokenAddress,
        erc20.encodeFunctionData("associate"),
        0n,
        feeCeilings.associate,
      ))
    )
      return;
    if (!loanFile) await publicHeadroom(p);
  }
  const draw = await step("borrow", leaf, "borrow", [offerId, 1]);
  if (!draw) return;
  const loanId = event(draw, target, "Borrowed").loanId;
  await record(dir, "drawn", { loanId: String(loanId) });
  const l = await p.getFunction("loan").staticCall(loanId),
    scheduled = event(draw, target, "Scheduled");
  console.log(
    stringify({
      target,
      path,
      borrowHash: draw.hash,
      loanId,
      offerId,
      schedule: scheduled.schedule,
      payer: l.payer,
      due: l.due,
      scheduledAt: scheduled.expiry,
      gasLimit: scheduled.gasLimit,
      reserve: scheduled.reserveTinybars,
      payerWeiAtDraw: await rpc.getBalance(l.payer, draw.blockNumber),
    }),
  );
  await verifyDefault(
    p,
    path,
    loanId,
    draw,
    mode === "isolated",
    seedSigner,
    tx,
  );
}

async function verifyDefault(
  p: Contract,
  path: string[],
  loanId: bigint,
  draw: TransactionReceipt,
  isolated: boolean,
  admin: Signer,
  tx: FixtureTransactions,
) {
  const address = getAddress(await p.getAddress()),
    loan = await p.getFunction("loan").staticCall(loanId);
  const scheduled = event(draw, address, "Scheduled");
  const evidence = await scheduledEvidence(
    address,
    loan.payer,
    loan.schedule,
    loanId,
    scheduled.gasLimit,
  );
  check(
    evidence.expiry === String(scheduled.expiry) + ".000000000",
    "Native expiry differs from the original draw",
  );
  if (evidence.status === "pending") {
    console.log(stringify(evidence));
    return;
  }
  const { scheduleId, timestamp, block: blockNumber } = evidence,
    oldBlock = blockNumber - 1;
  check(blockNumber > draw.blockNumber, "Invalid callback block");
  const raw = logPage(
    await query(
      "/contracts/" +
        address +
        "/results/logs?limit=100&timestamp=" +
        timestamp,
    ),
  );
  check(raw.next === null, "Unexpected event pagination at callback timestamp");
  const events = raw.logs
    .filter((l) => l.address === address && l.timestamp === timestamp)
    .map((l) => iface.parseLog(l))
    .filter((e) => e !== null);
  const losses = events.filter((e) => e.name === "LossApplied");
  const principal = isolated ? 50000n : 1n;
  check(
    losses.length === path.length &&
      events.some(
        (e) =>
          e.name === "Defaulted" &&
          e.args.loanId === loanId &&
          e.args.principal === principal,
      ),
    "Missing per-edge default evidence",
  );
  const logsInBlock = await rpc.getLogs({
    address,
    fromBlock: blockNumber,
    toBlock: blockNumber,
  });
  const related = logsInBlock.filter(
    (l) =>
      l.topics[0] === iface.getEvent("Defaulted")!.topicHash &&
      iface.decodeEventLog("Defaulted", l.data, l.topics).loanId === loanId,
  );
  check(related.length === 1, "Missing unique callback in RPC block");
  const concurrent = logsInBlock.some(
    (l) => l.transactionHash !== related[0]!.transactionHash,
  );
  const positions = [];
  for (let i = 0; i < path.length; i++) {
    const who = path[i]!,
      before = await p
        .getFunction("account")
        .staticCall(who, { blockTag: oldBlock }),
      after = await p
        .getFunction("account")
        .staticCall(who, { blockTag: blockNumber });
    const l = losses.find((e) => e.args.node === who)?.args;
    const child = path[i + 1] ?? ZeroAddress;
    check(
      l &&
        l.loanId === loanId &&
        l.child === child &&
        l.edgeReduction === (child === ZeroAddress ? 0n : principal) &&
        (i === 0
          ? l.baseBurn + l.earnedBurn === principal
          : l.baseBurn === 0n && l.earnedBurn === 0n) &&
        (!isolated || l.earnedBurn === 0n),
      "Incorrect edge loss for " + who,
    );
    if (i === 0 && l.baseBurn > 0n)
      check(
        events.some(
          (e) =>
            e.name === "SeedCapitalLoss" &&
            e.args.seed === who &&
            e.args.amount === l.baseBurn,
        ),
        "Missing matching seed share burn",
      );
    const transactionOnly = !isolated && i === 0 && concurrent;
    if (!transactionOnly)
      check(
        after.incoming === before.incoming - (i ? principal : 0n) &&
          after.outgoing ===
            before.outgoing - (child !== ZeroAddress ? principal : 0n) &&
          after.base === before.base - l.baseBurn &&
          after.earned === before.earned - l.earnedBurn &&
          after.debt ===
            before.debt - (i === path.length - 1 ? principal : 0n) &&
          after.activeLoan === 0n,
        "Unexpected post-default position",
      );
    positions.push({
      who,
      before: [...before],
      after: [...after],
      sharedBlock: transactionOnly,
      edgeReduction: l.edgeReduction,
      earnedBurn: l.earnedBurn,
      baseBurn: l.baseBurn,
    });
  }
  check(
    (await p.getFunction("loan").staticCall(loanId, { blockTag: blockNumber }))
      .status === 3n &&
      (await p.getFunction("limits").staticCall({ blockTag: blockNumber }))
        .paused === isolated,
    "Unexpected breaker or loan outcome",
  );
  check(
    events.some(
      (e) => e.name === "RiskPaused" && e.args.triggerLoan === loanId,
    ) === isolated,
    "Unexpected breaker event",
  );
  const fees = BigInt(evidence.fee) * TINY,
    payerBefore = await rpc.getBalance(loan.payer, oldBlock),
    payerAfter = await rpc.getBalance(loan.payer, blockNumber);
  check(
    payerBefore - payerAfter === fees,
    "Native execution fee differs from payer debit",
  );
  const report = {
    fixture: isolated ? "isolated-breaker" : "public-depth-eight",
    target: address,
    scheduleId,
    payer: loan.payer,
    loanId,
    drawHash: draw.hash,
    callbackBlock: blockNumber,
    execution: timestamp,
    nativeId: evidence.txId,
    nativeHash: evidence.hash.base64,
    nativeHashHex: evidence.hash.hex,
    attestationDigest: evidence.hash.digest,
    scheduleLink: evidence.scheduleLink,
    executionLink: evidence.executionLink,
    executionHashScan: evidence.executionHashScan,
    fundedReserveTinybars: String(
      event(draw, address, "Scheduled").reserveTinybars,
    ),
    payerBalanceAtDrawWei: await rpc.getBalance(loan.payer, draw.blockNumber),
    gasUsed: evidence.gas,
    chargedTinybars: evidence.fee,
    payerBeforeWei: payerBefore,
    payerAfterWei: payerAfter,
    positions,
  };
  const stored = await record(tx.dir, "default-evidence", report);
  check(
    stringify(stored) === stringify(report),
    "Historical result differs from saved fixture evidence",
  );
  console.log(stringify(stored));
  if (isolated) {
    const earliest = Number(timestamp.split(".")[0]) + 86400;
    const latest = await rpc.getBlock("latest");
    check(latest, "Chain time unavailable");
    if (latest.timestamp < earliest) {
      console.log(
        stringify({
          target: address,
          status: "isolated-cooldown",
          resetAfter: earliest,
        }),
      );
      return;
    }
    if (
      !(await p.getFunction("limits").staticCall()).paused &&
      !(await existing(join(tx.dir, "reset.json")))
    )
      throw Error("Unexpected unjournaled breaker reset");
    const reset = await tx.send(
      "reset",
      admin,
      address,
      iface.encodeFunctionData("resetBreaker"),
      0n,
      feeCeilings.reset,
    );
    if (reset) {
      check(
        event(reset, address, "RiskResumed").admin === admin.address &&
          !(
            await p
              .getFunction("limits")
              .staticCall({ blockTag: reset.blockNumber })
          ).paused,
        "Reset receipt mismatch",
      );
    }
  }
}
if (import.meta.main) {
  try {
    await main();
  } finally {
    await rpc.destroy();
  }
}
