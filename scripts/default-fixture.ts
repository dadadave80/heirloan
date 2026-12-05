// Run one bounded fixture on chain 296. The primary product uses a one-base-unit loss.
// The rolling-threshold measurement uses a separately addressed, seed-administered Diamond.
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  Contract,
  HDNodeWallet,
  Interface,
  JsonRpcProvider,
  Wallet,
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
const mirror = "https://testnet.mirrornode.hedera.com/api/v1";
const base = resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? ".");
const mode = process.argv[2],
  write = process.argv.includes("--broadcast-testnet");
const stringify = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? String(x) : x));
const nativeId = (n: bigint) => "0.0." + n;
const product = (a: string) => new Contract(a, iface, rpc);
async function query(path: string) {
  const r = await fetch(mirror + path, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  check(r.ok, "Mirror evidence unavailable: " + r.status);
  return r.json();
}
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
  return Array.from(v, (f: any) => ({
    address: getAddress(f.facetAddress),
    selectors: Array.from(f.functionSelectors, String).sort(),
  })).sort((a, b) => a.address.localeCompare(b.address));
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
    const q = await query(url.pathname.replace(/^\/api\/v1/, "") + url.search);
    for (const log of q.logs) {
      check(getAddress(log.address) === publicDiamond, "Unrelated log");
      loss += iface.decodeEventLog("Defaulted", log.data, log.topics).principal;
    }
    path = q.links.next;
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
  const account = await res.json();
  check(
    getAddress(account.evm_address) === actor && !account.deleted,
    "Unexpected fixture native identity",
  );
  return account;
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
  const tx = new FixtureTransactions(rpc, dir, write);
  const seedSigner = await wallet(".env-underwriter", "wallet.json");
  check(seedSigner.address === seed, "Wrong fixture seed");
  const liquid = await usdc.getFunction("balanceOf").staticCall(seed);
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
      await tx.send("deploy", seedSigner, factoryAddress, deployData);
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
    return tx.send(key, w, target, iface.encodeFunctionData(func, args), value);
  }
  async function expiry(key: string) {
    const file = key + "-expiry";
    const old = await existing<{ value: number }>(join(dir, file + ".json"));
    if (old) return old.value;
    const block = await rpc.getBlock("latest");
    check(block, "Missing chain time");
    const v = { value: block.timestamp + 7 * 86400 };
    return write ? (await record(dir, file, v)).value : v.value;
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
  const loanFile = await existing<{ loanId: string }>(join(dir, "drawn.json"));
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
        !(await existing(join(dir, key + ".json"))) &&
        !(await activatedAccount(target, parent.address))
      )
        return;
      lastApp = id(
        "Heirloan public depth fixture v1:" + target + ":" + leaf.address,
      );
      const existingEdge = await p
        .getFunction("account")
        .staticCall(leaf.address);
      if (!(await existing(join(dir, key + ".json"))))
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
      !t.tokens.length &&
      !(await tx.send(
        "associate",
        leaf,
        tokenAddress,
        erc20.encodeFunctionData("associate"),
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
  const scheduleId = nativeId(BigInt(loan.schedule));
  const schedule = await query("/schedules/" + scheduleId);
  if (!schedule.executed_timestamp) {
    console.log(
      stringify({
        scheduleId,
        status: "awaiting-native-execution",
        expiry: schedule.expiration_time,
      }),
    );
    return;
  }
  const timestamp = schedule.executed_timestamp;
  check(
    /^\d{10}\.\d{9}$/.test(timestamp),
    "Invalid schedule execution timestamp",
  );
  const facts = await query("/transactions?timestamp=" + timestamp);
  const native = facts.transactions.find(
    (r: any) =>
      r.consensus_timestamp === timestamp &&
      r.scheduled &&
      r.result === "SUCCESS",
  );
  check(
    native &&
      native.name === "CONTRACTCALL" &&
      Number.isSafeInteger(native.charged_tx_fee),
    "Native scheduled receipt is incomplete",
  );
  const targetRecord = await query("/contracts/" + address),
    payerRecord = await query("/contracts/" + loan.payer);
  const result = await query(
    "/contracts/" + targetRecord.contract_id + "/results/" + timestamp,
  );
  check(
    (getAddress(result.to) === address ||
      BigInt(result.to) === BigInt(targetRecord.contract_id.split(".")[2])) &&
      native.entity_id === targetRecord.contract_id &&
      result.timestamp === timestamp &&
      result.result === "SUCCESS" &&
      Number(result.gas_used) > 0 &&
      Number(result.gas_used) <= 600000 &&
      schedule.payer_account_id === payerRecord.contract_id,
    "Native payer, target or scheduled gas mismatch",
  );
  check(
    result.function_parameters.toLowerCase() ===
      iface.encodeFunctionData("finalize", [loanId]).toLowerCase(),
    "Wrong scheduled finalize calldata",
  );
  const blockNumber = Number(result.block_number),
    oldBlock = blockNumber - 1;
  check(
    blockNumber > draw.blockNumber && Number.isSafeInteger(blockNumber),
    "Invalid callback block",
  );
  const raw = await query(
    "/contracts/" + address + "/results/logs?limit=100&timestamp=" + timestamp,
  );
  const events = raw.logs
    .filter((l: any) => getAddress(l.address) === address)
    .map((l: any) => iface.parseLog(l))
    .filter(Boolean);
  const losses = events.filter((e: any) => e.name === "LossApplied");
  const principal = isolated ? 50000n : 1n;
  check(
    losses.length === path.length &&
      events.some(
        (e: any) =>
          e.name === "Defaulted" &&
          e.args.loanId === loanId &&
          e.args.principal === principal,
      ),
    "Missing per-edge default evidence",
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
    const l = losses.find((e: any) => e.args.node === who)?.args;
    const child = path[i + 1] ?? ZeroAddress;
    check(
      l &&
        l.loanId === loanId &&
        l.child === child &&
        l.edgeReduction === (child === ZeroAddress ? 0n : principal) &&
        l.baseBurn === (i === 0 ? principal : 0n) &&
        l.earnedBurn === 0n,
      "Incorrect edge loss for " + who,
    );
    check(
      after.incoming === before.incoming - (i ? principal : 0n) &&
        after.outgoing ===
          before.outgoing - (child !== ZeroAddress ? principal : 0n) &&
        after.base === before.base - (i === 0 ? principal : 0n) &&
        after.debt === before.debt - (i === path.length - 1 ? principal : 0n) &&
        after.activeLoan === 0n,
      "Unexpected post-default position",
    );
    positions.push({ who, before: [...before], after: [...after] });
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
      (e: any) => e.name === "RiskPaused" && e.args.triggerLoan === loanId,
    ) === isolated,
    "Unexpected breaker event",
  );
  const debit = native.transfers?.find(
    (t: { account: string; amount: number }) =>
      t.account === payerRecord.contract_id,
  );
  check(
    debit?.amount === -native.charged_tx_fee && native.charged_tx_fee > 0,
    "Native transfer list does not match the schedule payer fee",
  );
  const fees = BigInt(native.charged_tx_fee) * TINY,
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
    nativeId: native.transaction_id,
    nativeHash: native.transaction_hash,
    scheduleLink: mirror + "/schedules/" + scheduleId,
    executionLink: mirror + "/transactions?timestamp=" + timestamp,
    executionHashScan: "https://hashscan.io/testnet/transaction/" + timestamp,
    fundedReserveTinybars: 300000000,
    payerBalanceAtDrawWei: await rpc.getBalance(loan.payer, draw.blockNumber),
    gasUsed: result.gas_used,
    chargedTinybars: native.charged_tx_fee,
    payerBeforeWei: payerBefore,
    payerAfterWei: payerAfter,
    positions,
  };
  console.log(stringify(report));
  await record(tx.dir, "default-evidence", report);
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
