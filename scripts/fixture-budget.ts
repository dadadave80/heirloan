import { ADMIN, ADMIN_ID } from "./fixture-admin";
import {
  activationExclusions,
  nativeRowFingerprint,
} from "./ens-funding-exclusions";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  HDNodeWallet,
  Interface,
  Wallet,
  getAddress,
  id,
  type JsonRpcProvider,
} from "ethers";
import {
  check,
  TINY,
  HBAR,
  verifyFixtureRoot,
  existing,
  record,
} from "./fixture-transactions";
import {
  fields,
  rows,
  text,
  mirrorJson,
  type Retrieve,
} from "./schedule-evidence";

// Public Mirror watermark captured before the first authorized fixture transfer.
export const FUNDING_ANCHOR = "1796436124.626372104";
export { ADMIN, ADMIN_ID } from "./fixture-admin";
const origin = "https://testnet.mirrornode.hedera.com";
// Independently matched Ethereum calldata, native record and gross hbar1 debit.
// Each exception applies only to this immutable successful consensus record.
const priorStageReceipts = new Map([
  [
    "1796450547.067848956",
    {
      target: "0.0.11737004",
      fee: 12847610,
      debit: 12847610n,
      hash: "bSm4XuJLtqDXl+nLVxSlN8k3ivmeWpLe5q+yWo3FWSWG2UqcNDVlo2Lx1uVnVFFH",
    },
  ],
  [
    "1796450708.997400104",
    {
      target: "0.0.11740754",
      fee: 115492640,
      debit: 1365492640n,
      hash: "iTV9PcYX4rLkHVamNr8ymQSX+YDuIXjp3VhqkN3KqenEYkyQaOSv7VAgDB+vYdt4",
    },
  ],
  [
    "1796450996.039107104",
    {
      target: "0.0.429274",
      fee: 7002640,
      debit: 7002640n,
      hash: "Nr/6i/QuNqDqUc1WO38LTaOL/r7Enn83vCa0DY0qAdim/4P0Wu1izbyH9ZalUl9T",
    },
  ],
]);
export function fundingDebit(x: unknown, recipients: ReadonlySet<string>) {
  const tx = fields(x);
  text(tx.consensus_timestamp, /^\d{10}\.\d{9}$/, "funding time");
  const legs = rows(tx.transfers).map(fields);
  const debit = legs
    .filter((t) => t.account === ADMIN_ID)
    .reduce((n, t) => {
      check(
        typeof t.amount === "number" && Number.isSafeInteger(t.amount),
        "Invalid admin amount",
      );
      return t.amount < 0 ? n - BigInt(t.amount) : n;
    }, 0n);
  const isPayer =
    typeof tx.transaction_id === "string" &&
    tx.transaction_id.startsWith(ADMIN_ID + "-");
  if (debit === 0n && !isPayer) return 0n;
  const credited = legs
    .filter((t) => typeof t.account === "string" && recipients.has(t.account))
    .reduce((sum, t) => {
      check(
        typeof t.amount === "number" && Number.isSafeInteger(t.amount),
        "Invalid recipient amount",
      );
      return t.amount > 0 ? sum + BigInt(t.amount) : sum;
    }, 0n);
  const fee = tx.charged_tx_fee;
  check(
    typeof fee === "number" && Number.isSafeInteger(fee) && fee >= 0,
    "Invalid charged fee",
  );
  const prior = priorStageReceipts.get(String(tx.consensus_timestamp));
  if (
    prior &&
    credited === 0n &&
    tx.name === "ETHEREUMTRANSACTION" &&
    tx.result === "SUCCESS" &&
    tx.transaction_hash === prior.hash &&
    tx.entity_id === prior.target &&
    fee === prior.fee &&
    debit === prior.debit
  )
    return 0n;
  const created =
    tx.name === "CRYPTOCREATEACCOUNT" &&
    typeof tx.entity_id === "string" &&
    recipients.has(tx.entity_id);
  if (credited > 0n || created || tx.result !== "SUCCESS") {
    const gross = credited + BigInt(fee);
    return (gross > debit ? gross : debit) * TINY;
  }
  // Count other hbar1 fees conservatively, including fixture refund attestations.
  return BigInt(fee) * TINY;
}
/** A settled slot is charged at its real native debit, including child creation fees. */
export async function settledFundingDebit(
  hash: string,
  recipient: string,
  value: bigint,
  block: number,
  load: Retrieve = mirrorJson,
) {
  const result = fields(await load("/contracts/results/" + hash));
  check(
    result.hash === hash &&
      result.block_number === block &&
      result.result === "SUCCESS",
    "Wrong funding EVM receipt",
  );
  const stamp = text(result.timestamp, /^\d{10}\.\d{9}$/, "funding timestamp");
  const account = fields(await load("/accounts/" + recipient));
  const recipientId = text(
    account.account,
    /^0\.0\.[1-9]\d*$/,
    "funded account",
  );
  check(
    getAddress(
      text(account.evm_address, /^0x[0-9a-f]{40}$/i, "funded address"),
    ) === recipient,
    "Wrong funding recipient",
  );
  const matches = rows(
    fields(await load("/transactions?timestamp=" + stamp)).transactions,
  )
    .map(fields)
    .filter(
      (t) =>
        t.consensus_timestamp === stamp &&
        t.name === "ETHEREUMTRANSACTION" &&
        t.nonce === 0 &&
        t.result === "SUCCESS",
    );
  check(matches.length === 1, "Unconfirmed native funding parent");
  const parent = matches[0]!;
  const legs = rows(parent.transfers)
    .map(fields)
    .filter((t) => t.account === recipientId);
  check(
    legs.length === 1 &&
      typeof legs[0]?.amount === "number" &&
      Number.isSafeInteger(legs[0].amount) &&
      BigInt(legs[0].amount) * TINY === value,
    "Unexpected native recipient credit",
  );
  const txId = text(
    parent.transaction_id,
    /^0\.0\.[1-9]\d*-\d{10}-\d{9}$/,
    "funding ID",
  );
  const body = fields(await load("/transactions/" + txId));
  check(
    body.links === undefined || fields(body.links).next === null,
    "Incomplete funding transfer group",
  );
  const group = rows(body.transactions).map(fields);
  check(
    group.filter(
      (t) =>
        t.consensus_timestamp === stamp &&
        t.name === "ETHEREUMTRANSACTION" &&
        t.nonce === 0,
    ).length === 1,
    "Funding parent missing from group",
  );
  // The native transaction ID binds its child records. Include every negative hbar1 leg.
  let debit = 0n;
  for (const tx of group) {
    check(
      tx.transaction_id === txId,
      "Unexpected native funding transaction ID",
    );
    for (const l of rows(tx.transfers).map(fields)) {
      if (l.account !== ADMIN_ID) continue;
      check(
        typeof l.amount === "number" && Number.isSafeInteger(l.amount),
        "Invalid native funding debit",
      );
      if (l.amount < 0) debit -= BigInt(l.amount) * TINY;
    }
  }
  check(debit >= value, "Missing hbar1 funding debit");
  return debit;
}
export async function chainFunding(
  rpc: JsonRpcProvider,
  recipients: readonly string[],
  load: Retrieve = mirrorJson,
) {
  const tip = fields(
    rows(fields(await load("/blocks?order=desc&limit=1")).blocks)[0],
  );
  const height = Number(tip.number),
    until = text(
      fields(tip.timestamp).to,
      /^\d{10}\.\d{9}$/,
      "funding watermark",
    );
  check(
    Number.isSafeInteger(height) && until >= FUNDING_ANCHOR,
    "Stale Mirror funding watermark",
  );
  const [indexed, latest, pending] = await Promise.all([
    rpc.getTransactionCount(ADMIN, height),
    rpc.getTransactionCount(ADMIN, "latest"),
    rpc.getTransactionCount(ADMIN, "pending"),
  ]);
  check(
    indexed === latest && pending === latest,
    "Wait for hbar1 nonce and Mirror funding records to reconcile",
  );
  const ids = new Set<string>();
  for (const a of recipients) {
    const res = await fetch(origin + "/api/v1/accounts/" + a, {
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) continue;
    check(res.ok, "Funding account lookup unavailable");
    const row = fields(await res.json());
    check(
      getAddress(
        text(row.evm_address, /^0x[0-9a-f]{40}$/i, "funding alias"),
      ) === a,
      "Funding account alias mismatch",
    );
    ids.add(text(row.account, /^0\.0\.[1-9]\d*$/, "funding account"));
  }
  const exclusions = await activationExclusions(rpc, load, height, recipients);
  let path: string | null =
      "/transactions?account.id=" +
      ADMIN_ID +
      "&order=asc&limit=100&timestamp=gt:" +
      FUNDING_ANCHOR +
      "&timestamp=lte:" +
      until,
    total = 0n;
  while (path) {
    const page = fields(await load(path));
    for (const t of rows(page.transactions)) {
      if (!exclusions.delete(nativeRowFingerprint(t)))
        total += fundingDebit(t, ids);
    }
    const link = fields(page.links).next;
    check(
      link === null ||
        (typeof link === "string" && link.startsWith("/api/v1/transactions?")),
      "Unexpected funding pagination",
    );
    path = link === null ? null : link.slice(7);
  }
  return total;
}
export function valueNeeded(required: bigint, balance: bigint) {
  return required > balance ? required - balance : 0n;
}
export const ceiling = (millihbar: number) =>
  (BigInt(millihbar) * HBAR) / 1000n;
export const feeCeilings = {
  conservation: ceiling(720),
  edge: ceiling(750),
  deploy: ceiling(12300),
  configure: ceiling(550),
  approve: ceiling(2000),
  deposit: ceiling(500),
  isolatedOffer: ceiling(940),
  publicOffer: ceiling(900),
  fund: ceiling(400),
  borrow: ceiling(6400),
  associate: ceiling(2100),
  reset: ceiling(300),
  topup: ceiling(220),
  isolatedTopup: ceiling(120),
};

type Scope = "public" | "isolated" | "conservation";
type Req = {
  scope: string;
  step: string;
  from: string;
  to: string;
  data: string;
  value: string;
};
export const firstFundingFee = ceiling(1800);
export function fundingFeeCeiling(isolated: boolean, fresh: boolean) {
  check(
    !isolated || !fresh,
    "Isolated seed must already have a native account",
  );
  if (fresh) return firstFundingFee;
  return isolated ? feeCeilings.isolatedTopup : feeCeilings.topup;
}
const selectors: Record<string, string> = {
  sponsor: "sponsor(address,uint256,bytes32,uint64,bytes)",
  offer: "offer(address,uint256,uint64,uint256,uint64,bytes32)",
  fund: "fundSchedule(uint256)",
  borrow: "borrow(uint256,uint256)",
  deploy:
    "deployStrict((bytes32,uint64,bytes4[])[],(address,uint8,bytes4[])[],address,bytes,bytes32)",
  limits: "configureLimits(uint256,uint256,uint256,uint64)",
  schedule: "configureSchedule(uint64,uint256,uint256)",
  treasury: "setPremiumTreasury(address)",
  "allow-seed": "setSeed(address,bool)",
  approve: "approve(address,uint256)",
  deposit: "deposit(uint256,address)",
  reset: "resetBreaker()",
  associate: "associate()",
};
export function stepPolicy(scope: Scope, step: string) {
  if (scope === "conservation") {
    check(/^child-(?:[0-9]|1[0-9])$/.test(step), "Unknown conservation step");
    return { action: "sponsor", fee: feeCeilings.conservation };
  }
  if (scope === "public" && /^edge-[1-8]$/.test(step))
    return { action: "sponsor", fee: feeCeilings.edge };
  if (scope === "public" && (step === "associate" || step === "activate"))
    return { action: step, fee: feeCeilings.associate };
  if (scope === "public" && step === "offer")
    return { action: step, fee: feeCeilings.publicOffer };
  if (["offer", "fund", "borrow"].includes(step))
    return {
      action: step,
      fee:
        step === "offer"
          ? feeCeilings.isolatedOffer
          : step === "fund"
            ? feeCeilings.fund
            : feeCeilings.borrow,
    };
  check(scope === "isolated", "Unknown public fixture step");
  if (["limits", "schedule", "treasury", "allow-seed"].includes(step))
    return { action: step, fee: feeCeilings.configure };
  check(
    step === "deploy" ||
      step === "approve" ||
      step === "deposit" ||
      step === "reset",
    "Unknown isolated fixture step",
  );
  return { action: step, fee: feeCeilings[step] };
}
export function bindRequest(
  req: Req,
  scope: Scope,
  diamond: string,
  token: string,
  factory: string,
  path: readonly string[],
) {
  const { action, fee } = stepPolicy(scope, req.step);
  const to =
    action === "deploy"
      ? factory
      : action === "associate" || action === "approve"
        ? token
        : action === "activate"
          ? req.from
          : diamond;
  check(
    req.to === to && req.value === String(action === "fund" ? 3n * HBAR : 0n),
    "Funding target or value outside scope",
  );
  if (action !== "activate")
    check(
      req.data.slice(0, 10) === id(selectors[action]!).slice(0, 10),
      "Unexpected funded method",
    );
  else check(req.data === "0x", "Unexpected activation calldata");
  if (scope === "isolated" && action === "offer") {
    const seed = "0x27948195325941D2Cb528c075338335EdF02c79C";
    check(
      diamond === "0x34Ef74aA32727E6F1579458fe59646f1eD9af698" &&
        req.from === seed,
      "Wrong isolated offer sponsor or Diamond",
    );
    const abi = new Interface(["function " + selectors.offer]);
    const [, , , , expiry] = abi.decodeFunctionData("offer", req.data);
    const app = id("Heirloan isolated default v1:" + diamond);
    check(
      expiry > 0n &&
        req.data ===
          abi.encodeFunctionData("offer", [seed, 50000, 120, 1, expiry, app]),
      "Wrong isolated self-loan offer terms",
    );
  }
  if (scope === "public" && action === "offer") {
    check(
      path.length === 8 && req.from === path[6],
      "Wrong depth offer sponsor",
    );
    const abi = new Interface(["function " + selectors.offer]);
    const [, , , , expiry] = abi.decodeFunctionData("offer", req.data);
    const leaf = path[7]!;
    const app = id("Heirloan public depth fixture v1:" + diamond + ":" + leaf);
    const expected = abi.encodeFunctionData("offer", [
      leaf,
      1,
      120,
      1,
      expiry,
      app,
    ]);
    check(req.data === expected, "Wrong depth offer terms");
  }
  return fee;
}
export type Allowance = {
  address: string;
  cost: bigint;
  topups: number;
  fresh: boolean;
};
export function openingAllowances(
  scope: Scope,
  seed: string,
  buyer: string,
  path: readonly string[],
): Allowance[] {
  const f = feeCeilings;
  if (scope === "conservation")
    return [
      { address: buyer, cost: 20n * f.conservation, topups: 20, fresh: false },
    ];
  if (scope === "isolated")
    return [
      {
        address: seed,
        cost:
          f.deploy +
          4n * f.configure +
          f.approve +
          f.deposit +
          f.isolatedOffer +
          f.fund +
          3n * HBAR +
          f.borrow +
          f.reset,
        topups: 11,
        fresh: false,
      },
    ];
  check(path.length === 8, "Expected eight dedicated depth signers");
  return [
    {
      address: seed,
      cost: f.edge + f.fund + 3n * HBAR,
      topups: 2,
      fresh: false,
    },
    ...path.map((address, i) => ({
      address,
      cost:
        i === 7
          ? f.associate + f.borrow
          : f.edge + (i === 6 ? f.publicOffer : 0n),
      topups: i === 6 || i === 7 ? 3 : 2,
      fresh: true,
    })),
  ];
}
export async function requireAffordable(
  scope: Scope,
  rpc: JsonRpcProvider,
  seed: string,
  buyer: string,
  path: readonly string[],
  spent: bigint,
) {
  let gross = 0n,
    need = 0n;
  for (const a of openingAllowances(scope, seed, buyer, path)) {
    const balance = await rpc.getBalance(a.address);
    gross += a.cost;
    const deficit = valueNeeded(a.cost, balance);
    const ordinaryFee = fundingFeeCeiling(scope === "isolated", false);
    if (deficit > 0n) {
      const creation =
        a.fresh && balance === 0n ? firstFundingFee - ordinaryFee : 0n;
      need +=
        deficit +
        BigInt(a.topups) * ordinaryFee +
        creation +
        (creation > 0n ? TINY : 0n);
    }
  }
  console.log(
    JSON.stringify({
      fixture: scope,
      totalSignedOperationCeilingsWei: String(gross),
      maxAdditionalFundingIncludingFeesWei: String(need),
      knownPriorFundingWei: String(spent),
    }),
  );
  check(
    spent + need <= 50n * HBAR,
    "Whole fixture exceeds remaining 50 HBAR allowance. No live start authorized at these bounds.",
  );
}

export async function admit(
  scope: Scope,
  rpc: JsonRpcProvider,
  base: string,
  dir: string,
  write: boolean,
) {
  if (write)
    check(
      Boolean(process.env.HEIRLOAN_FIXTURE_HOME),
      "Set HEIRLOAN_FIXTURE_HOME to the canonical journal directory",
    );
  if (write && scope !== "conservation") {
    const diamond = "0xe0b2b709b8a2f796d765b83efd4659443e0afb19";
    const prerequisite =
      scope === "public"
        ? ["conservation-" + diamond, "evidence.json"]
        : ["public-" + diamond, "default-evidence.json"];
    check(
      await existing(join(base, ".env-conservation", ...prerequisite)),
      "Previous fixture has not completed its verified evidence.",
    );
  }
  const first =
    scope === "isolated" ? "deploy" : scope === "public" ? "edge-1" : "child-0";
  if (
    (await existing(join(dir, "admission.json"))) &&
    (await existing(join(dir, first + ".json")))
  )
    return;
  const root = await Wallet.fromEncryptedJson(
    await readFile(join(base, ".env-conservation", "children.json"), "utf8"),
    await readFile(join(base, ".env-s4-buyer", "password"), "utf8"),
  );
  check(root instanceof HDNodeWallet, "Wrong fixture derivation");
  verifyFixtureRoot(root);
  const path = Array.from(
    { length: 8 },
    (_, i) => root.deriveChild(20 + i).address,
  );
  const projectSeed = "0x27948195325941D2Cb528c075338335EdF02c79C",
    buyer = "0x81529584971717651fF63780c13287a8dC49873a";
  const spent = await chainFunding(rpc, [projectSeed, buyer, ...path]);
  await requireAffordable(scope, rpc, projectSeed, buyer, path, spent);
  if (write)
    await record(dir, "admission", {
      scope,
      priorFundingWei: String(spent),
      fundingAnchor: FUNDING_ANCHOR,
    });
}
