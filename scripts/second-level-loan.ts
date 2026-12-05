// Public read-only preflight by default. The two explicit execution modes use dedicated testnet accounts.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  Contract,
  HDNodeWallet,
  Interface,
  JsonRpcProvider,
  Wallet,
  ZeroAddress,
  getAddress,
  id,
  verifyTypedData,
  type TransactionReceipt,
} from "ethers";
import { deployment, heirloanAbi } from "../web/generated/heirloan";
import { consentData } from "../agent/src/identity/records";
import {
  FixtureTransactions,
  verifyFixtureRoot,
  check,
  paddedGas,
  record,
  existing,
  HBAR,
} from "./fixture-transactions";
import { book, replayBooks, type Book } from "../agent/src/books";

const mirror = "https://testnet.mirrornode.hedera.com/api/v1";
const seed = getAddress("0x27948195325941d2cb528c075338335edf02c79c");
const sponsor = getAddress("0x81529584971717651ff63780c13287a8dc49873a");
export const child = getAddress("0x1B31942D4b8f6807F5d135911F3b8D3AE6E27E46");
const nativeSponsor = "0.0.11736454",
  nativeSeed = "0.0.11736783",
  vault = "0.0.11737004",
  asset = "0.0.429274";
const token = getAddress("0x0000000000000000000000000000000000068cda");
export const feeCaps = {
  associate: 250000000n,
  sponsor: 80000000n,
  offer: 100000000n,
  reserve: 25000000n,
  approve: 200000000n,
  borrow: 680000000n,
  repay: 70000000n,
} as const;
export const grantCapTinybars = 1500000000n;
export function nextFeeCap(
  step: keyof typeof feeCaps,
  spent: bigint,
  reserveRepayment = true,
) {
  check(spent >= 0n, "Invalid previous stage expenditure");
  const left =
    grantCapTinybars -
    spent -
    300000000n -
    (step === "repay" || !reserveRepayment ? 0n : feeCaps.repay);
  check(left > 0n, "Stage 3 cannot proceed within the 15-HBAR ceiling");
  return left < feeCaps[step] ? left : feeCaps[step];
}
export const executionFunding = {
  borrowerTinybars:
    300000000n +
    feeCaps.reserve +
    feeCaps.approve +
    feeCaps.borrow +
    feeCaps.repay,
  sponsorTinybars: feeCaps.sponsor + feeCaps.offer,
};
const principal = 1000n,
  premium = 100n,
  reserve = 300000000n,
  term = 7200;
const abi = new Interface(heirloanAbi),
  erc = new Interface([
    "function associate() returns (int256)",
    "function approve(address,uint256) returns(bool)",
    "function allowance(address,address) view returns(uint256)",
    "function balanceOf(address) view returns(uint256)",
  ]);
const json = (x: unknown) =>
  JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
type Native = {
  transaction_id: string;
  consensus_timestamp: string;
  nonce: number;
  result: string;
  charged_tx_fee: number;
  token_transfers: { account: string; token_id: string; amount: number }[];
  transfers: { account: string; amount: number }[];
};
async function read<T>(path: string, optional = false): Promise<T | null> {
  for (let attempt = 0; attempt < 24; attempt++) {
    const r = await fetch(mirror + path, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (optional && r.status === 404) return null;
    if (r.ok) return (await r.json()) as T;
    if (![404, 429, 500, 502, 503, 504].includes(r.status))
      throw Error("Mirror " + r.status + " for " + path);
    await Bun.sleep(1500);
  }
  throw Error(
    "Mirror has not confirmed " + path + "; rerun with the same journal",
  );
}
async function binding(address: string) {
  const info = await read<{
    account: string;
    evm_address: string;
    deleted: boolean;
    max_automatic_token_associations: number;
    balance: { balance: number };
  }>("/accounts/" + address + "?transactions=false", true);
  if (!info) return null;
  check(
    !info.deleted && getAddress(info.evm_address) === address,
    "Native account binding failed",
  );
  const tokenRows = await read<{
    tokens: { token_id: string; balance: number }[];
  }>("/accounts/" + info.account + "/tokens?token.id=" + asset);
  let autoAvailable = info.max_automatic_token_associations === -1;
  if (!tokenRows!.tokens.length && info.max_automatic_token_associations > 0) {
    const rel = await read<{
      tokens: { automatic_association: boolean }[];
      links: { next: string | null };
    }>("/accounts/" + info.account + "/tokens?limit=100");
    autoAvailable =
      rel!.links.next === null &&
      rel!.tokens.every((t) => typeof t.automatic_association === "boolean") &&
      rel!.tokens.filter((t) => t.automatic_association).length <
        info.max_automatic_token_associations;
  }
  return {
    automaticAssociationAvailable: autoAvailable,
    id: info.account,
    hbar: info.balance.balance,
    usdc: tokenRows!.tokens[0]?.balance ?? 0,
    associated: tokenRows!.tokens[0]?.token_id === asset,
  };
}
export function childName(account: string) {
  check(/^0\.0\.[1-9]\d*$/.test(account), "Invalid Hedera account ID");
  return "agent-" + account.slice(4) + ".applicant.seed.heirloan.eth";
}
function emitted(r: TransactionReceipt, address: string, name: string) {
  const logs = r.logs.filter(
    (l) =>
      getAddress(l.address) === address &&
      l.topics[0] === abi.getEvent(name)!.topicHash,
  );
  check(logs.length === 1, "Missing or ambiguous " + name);
  return abi.parseLog(logs[0]!)!.args;
}
export function confirmedTokenLeg(
  rows: Native[],
  payer: string | undefined,
  receiver: string,
  amount: number,
) {
  const matches = rows.filter(
    (r) =>
      r.result === "SUCCESS" &&
      r.token_transfers.length === 2 &&
      r.token_transfers.every((t) => t.token_id === asset) &&
      r.token_transfers.some(
        (t) => t.account === receiver && t.amount === amount,
      ) &&
      r.token_transfers.some(
        (t) =>
          t.account !== receiver &&
          (!payer || t.account === payer) &&
          t.amount === -amount,
      ),
  );
  check(
    matches.length === 1,
    "Expected exactly one matching successful native USDC leg",
  );
  return matches[0]!;
}
export function inHousePremiumGrant(rows: Native[], recipient: string) {
  const leg = confirmedTokenLeg(rows, undefined, recipient, 100);
  const donor = leg.token_transfers.find((t) => t.amount === -100)!.account;
  check(
    [nativeSeed, nativeSponsor, "0.0.10499114"].includes(donor),
    "Premium donor is not a registered in-house party",
  );
  return { leg, donor };
}
async function nativeRows(r: TransactionReceipt) {
  const result = await read<{
    timestamp: string;
    hash: string;
    result: string;
  }>("/contracts/results/" + r.hash);
  check(
    result?.hash.toLowerCase() === r.hash.toLowerCase() &&
      result.result === "SUCCESS",
    "Mirror EVM receipt differs from signed transaction",
  );
  const tx = await read<{ transactions: Native[] }>(
    "/transactions?timestamp=" + result.timestamp,
  );
  const parent = tx!.transactions.find(
    (t) =>
      t.consensus_timestamp === result!.timestamp &&
      t.nonce === 0 &&
      t.result === "SUCCESS",
  );
  check(parent, "Mirror parent receipt unavailable; resume existing journal");
  const batch = await read<{ transactions: Native[] }>(
    "/transactions/" + parent.transaction_id,
  );
  return { parent, rows: batch!.transactions };
}
export async function stageKeys(home: string) {
  const pw = await readFile(join(home, ".env-s4-buyer/password"), "utf8");
  const hd = await Wallet.fromEncryptedJson(
    await readFile(join(home, ".env-conservation/children.json"), "utf8"),
    pw,
  );
  check(hd instanceof HDNodeWallet, "Expected encrypted fixture root");
  verifyFixtureRoot(hd);
  const borrower = hd.deriveChild(28);
  check(borrower.address === child, "Unexpected child");
  return { borrower, pw };
}
export function verifyChildCash(
  grant: bigint,
  observed: bigint,
  spent: bigint,
) {
  check(
    grant >= 0n && observed >= 0n && spent >= 0n && grant - observed === spent,
    "Unexpected child HBAR movements outside the stage journal",
  );
}
async function main() {
  const mode = process.argv[2] ?? "--inspect";
  check(
    ["--inspect", "--associate-funded", "--execute-funded"].includes(mode),
    "Expected --inspect, --associate-funded or --execute-funded",
  );
  check(
    deployment?.chainId === 296,
    "Expected the Heirloan testnet deployment",
  );
  const diamond = getAddress(deployment.diamond);
  const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
    batchMaxCount: 1,
  });
  check((await rpc.getNetwork()).chainId === 296n, "Wrong network");
  const product = new Contract(diamond, abi, rpc),
    usdc = new Contract(token, erc, rpc);
  const block = await rpc.getBlockNumber();
  const account = (who: string, at = block) =>
    product.getFunction("account").staticCall(who, { blockTag: at });
  const [root, parent, node, owner, who, scheduling, limits, underlying] =
    await Promise.all([
      account(seed),
      account(sponsor),
      account(child),
      binding(sponsor),
      binding(child),
      product.getFunction("scheduleConfig").staticCall({ blockTag: block }),
      product.getFunction("limits").staticCall({ blockTag: block }),
      product.getFunction("asset").staticCall({ blockTag: block }),
    ]);
  check(
    getAddress(underlying) === token &&
      root.base > 0n &&
      parent.parent === seed &&
      parent.depth === 1n &&
      owner?.id === nativeSponsor,
    "Unexpected deployment or sponsor",
  );
  check(
    scheduling[0].reserve === reserve && scheduling[1] === seed,
    "Unexpected reserve or treasury",
  );
  let associationQuoteTinybars: bigint | null = null;
  if (who && !who.associated && !who.automaticAssociationAvailable) {
    const price = (await rpc.getFeeData()).gasPrice;
    check(price, "No association gas price");
    const estimate = await rpc.estimateGas({
      from: child,
      to: token,
      data: erc.encodeFunctionData("associate"),
    });
    associationQuoteTinybars =
      (paddedGas(estimate, price) * price + 9999999999n) / 10000000000n;
  }
  console.log(
    json({
      associationQuoteTinybars,
      block,
      chain: 296,
      diamond,
      sponsor: owner,
      childAddress: child,
      borrower: who,
      childName: who ? childName(who.id) : null,
      headroom: parent.limit - parent.debt,
      paused: limits.paused,
      edge: node.incoming,
      principal,
      premium,
      reserveTinybars: reserve,
      feeCapsTinybars: feeCaps,
      executionFunding,
      grantCapTinybars,
      historicalFeesTinybars: {
        sponsorAndOffer: 111548600,
        borrowerApproveDrawRepay: 655540000,
        reserveFunding: 11464800,
      },
    }),
  );
  if (mode === "--inspect") return;
  check(who, "Dedicated child needs HBAR activation; no transfer performed");
  if (
    mode === "--associate-funded" &&
    (who.associated || who.automaticAssociationAvailable)
  ) {
    console.log(
      who.associated
        ? "Native USDC relation already exists."
        : "A native auto-association slot is available. Settle the authorized premium grant and verify its token relation.",
    );
    return;
  }
  const home = resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? "."),
    dir = join(home, ".env-second-level", "loan");
  const activation = await existing<{
    transactionId: string;
    recipient: string;
    tinybars: string;
    fee: string;
  }>(join(dir, "activation.json"));
  const funded = await existing<{ tx: string }>(
    join(home, ".env-second-level", "grant-receipt.json"),
  );
  const ref =
    activation?.transactionId ??
    funded?.tx ??
    process.env.HEIRLOAN_STAGE3_ACTIVATION_TX;
  check(
    ref && /^0\.0\.[1-9]\d*-\d+-\d{9}$/.test(ref),
    "Missing dedicated child activation/grant receipt",
  );
  const { transactions: grantRows } = (await read<{ transactions: Native[] }>(
    "/transactions/" + ref,
  ))!;
  const received = grantRows
    .filter((r) => r.result === "SUCCESS")
    .flatMap((r) =>
      r.transfers.filter((t) => t.account === who.id && t.amount > 0),
    );
  check(
    received.length === 1,
    "Expected one native HBAR grant to the dedicated child",
  );
  const activationFee = grantRows
    .filter((r) => r.result === "SUCCESS")
    .reduce((n, r) => n + BigInt(r.charged_tx_fee), 0n);
  const credited = BigInt(received[0]!.amount);
  check(
    BigInt(who.hbar) <= credited,
    "Unrecorded child HBAR funding; reconcile all receipts before continuing",
  );
  const sourceDebits = grantRows
    .filter((r) => r.result === "SUCCESS")
    .flatMap((r) => r.transfers)
    .filter((t) => t.account === "0.0.10499114" && t.amount < 0);
  check(
    sourceDebits.reduce((n, t) => n - BigInt(t.amount), 0n) >= credited,
    "Native grant does not debit the approved funding account",
  );

  check(
    credited > 0n && credited + activationFee <= grantCapTinybars,
    "Stage-3 grant and funding fee exceed 15 HBAR",
  );
  await record(dir, "activation", {
    transactionId: ref,
    recipient: who.id,
    tinybars: String(credited),
    fee: String(activationFee),
  });
  let feesSpent = activationFee;
  const { borrower, pw } = await stageKeys(home);
  const tx = new FixtureTransactions(rpc, dir, true);
  if (mode === "--associate-funded") {
    if (!who.associated) {
      if (!(await existing(join(dir, "associate.json"))))
        verifyChildCash(credited, BigInt(who.hbar), 0n);
      const r = await tx.send(
        "associate",
        borrower,
        token,
        erc.encodeFunctionData("associate"),
        0n,
        nextFeeCap("associate", feesSpent) * 10000000000n,
      );
      check(r, "Missing association receipt");
      await nativeRows(r);
    }
    check(
      (await binding(child))?.associated,
      "Awaiting native token association; resume same journal",
    );
    return;
  }
  check(
    who.associated,
    "Child needs a native USDC association before the premium grant and payout",
  );
  const wallet = await Wallet.fromEncryptedJson(
    await readFile(join(home, ".env-s4-buyer/buyer.json"), "utf8"),
    pw,
  );
  check(wallet.address === sponsor, "Unexpected sponsor wallet");
  const app = id("Heirloan stage 3 in-house " + diamond + " " + child);
  const key = join(dir, "terms.json");
  let associationFee = 0n;
  const association = await existing<{ hash: string }>(
    join(dir, "associate.json"),
  );
  if (association) {
    const receipt = await rpc.getTransactionReceipt(association.hash);
    check(
      receipt?.status === 1 && receipt.from === child && receipt.to === token,
      "Missing dedicated child association receipt",
    );
    associationFee = BigInt((await nativeRows(receipt)).parent.charged_tx_fee);
  }
  if (!(await existing(key)))
    verifyChildCash(credited, BigInt(who.hbar), associationFee);
  feesSpent += associationFee;
  let initial = await existing<{
    expiry: number;
    ensExpiry: number;
    openingChildTinybars: string;
    associationFeeTinybars: string;
    premiumGrant: string;
    childId: string;
  }>(key);
  if (!initial) {
    check(
      node.parent === ZeroAddress &&
        node.activeLoan === 0n &&
        node.earned === 0n &&
        node.incoming === 0n,
      "Child is already in use; recover original private journal",
    );
    check(
      !limits.paused &&
        parent.limit - parent.debt >= principal + 2000n &&
        limits.edgeCap >= principal,
      "Insufficient unpaused sponsor headroom",
    );
    check(
      BigInt(who.hbar) >= 967004800n && BigInt(owner.hbar) >= 111548600n,
      "Fund the dedicated borrower and sponsor for the previously observed path before delegation",
    );
    check(
      who.usdc === Number(premium),
      "Fund exactly the child's 100-base-unit premium",
    );
    check(
      (await usdc.getFunction("allowance").staticCall(child, diamond)) === 0n,
      "Unexpected initial token allowance",
    );
    const ref = process.env.HEIRLOAN_STAGE3_PREMIUM_TX;
    check(
      ref && /^0\.0\.[1-9]\d*-\d+-\d{9}$/.test(ref),
      "Missing settled native premium-grant transaction ID",
    );
    const proof = await read<{ transactions: Native[] }>(
      "/transactions/" + ref,
    );
    inHousePremiumGrant(proof!.transactions, who.id);
    const now = Math.floor(Date.now() / 1000);
    initial = await record(dir, "terms", {
      expiry: now + 86400,
      ensExpiry: now + 30 * 86400,
      openingChildTinybars: String(who.hbar),
      associationFeeTinybars: String(associationFee),
      premiumGrant: ref,
      childId: who.id,
    });
  }
  check(initial.childId === who.id, "Unexpected activated account");
  const consentDomain = {
    name: "Heirloan",
    version: "1",
    chainId: 296,
    verifyingContract: diamond,
  };
  const types = {
    Sponsorship: [
      { name: "sponsor", type: "address" },
      { name: "child", type: "address" },
      { name: "applicationId", type: "bytes32" },
      { name: "expiry", type: "uint64" },
    ],
  };
  const fields = { sponsor, child, applicationId: app, expiry: initial.expiry };
  const signature = await record(
    dir,
    "sponsorship-consent",
    await borrower.signTypedData(consentDomain, types, fields),
  );
  check(
    verifyTypedData(consentDomain, types, fields, signature) === child,
    "Unexpected persisted sponsorship consent",
  );
  const ens = consentData(
    childName(who.id),
    child as `0x${string}`,
    BigInt(initial.ensExpiry),
  );
  const ensTypes = { Consent: [...ens.types.Consent] };
  const ensSignature = await record(
    dir,
    "ens-consent",
    await borrower.signTypedData(ens.domain, ensTypes, ens.message),
  );
  check(
    verifyTypedData(ens.domain, ensTypes, ens.message, ensSignature) === child,
    "Unexpected ENS signer",
  );
  await record(dir, "ens-input", {
    name: childName(who.id),
    account: child,
    expiresAt: String(initial.ensExpiry),
    signature: ensSignature,
    applicationId: app,
    childAccountId: who.id,
    parentName: "applicant.seed.heirloan.eth",
  });
  const premiumRows = (await read<{ transactions: Native[] }>(
    "/transactions/" + initial.premiumGrant,
  ))!.transactions;
  feesSpent += premiumRows
    .filter((r) => r.result === "SUCCESS")
    .reduce((n, r) => n + BigInt(r.charged_tx_fee), 0n);
  check(
    BigInt(initial.associationFeeTinybars) === associationFee,
    "Association receipt differs from opening journal",
  );
  let childOut = 0n;
  const receipts: { step: string; by: string; receipt: TransactionReceipt }[] =
    [];
  async function send(
    step: Exclude<keyof typeof feeCaps, "associate">,
    by: typeof wallet,
    to: string,
    data: string,
    value = 0n,
  ) {
    if (!(await existing(join(dir, step + ".json")))) {
      const cashWei = await rpc.getBalance(child);
      verifyChildCash(
        BigInt(initial!.openingChildTinybars) * 10000000000n,
        cashWei,
        childOut,
      );
    }
    const r = await tx.send(
      step,
      by,
      to,
      data,
      value,
      nextFeeCap(step, feesSpent) * 10000000000n,
      step === "borrow" ? feeCaps.repay * 10000000000n : 0n,
      step === "borrow",
    );
    check(r, "Expected a recorded native transaction");
    const charged = BigInt((await nativeRows(r)).parent.charged_tx_fee);
    feesSpent += charged;
    if (by.address === child) childOut += charged * 10000000000n + value;
    check(
      feesSpent + 300000000n <= grantCapTinybars,
      "Cumulative stage reserve and native fees exceed grant ceiling",
    );
    receipts.push({ step, by: by.address, receipt: r });
    return r;
  }
  const edgeReceipt = await send(
    "sponsor",
    wallet,
    diamond,
    abi.encodeFunctionData("sponsor", [
      child,
      principal,
      app,
      initial.expiry,
      signature,
    ]),
  );
  const edge = emitted(edgeReceipt, diamond, "DelegationChanged");
  check(
    edge.parent === sponsor &&
      edge.child === child &&
      edge.applicationId === app &&
      edge.oldAmount === 0n &&
      edge.newAmount === principal,
    "Unexpected delegated edge",
  );
  const [p0, p1, c1, s0, s1] = await Promise.all([
    account(sponsor, edgeReceipt.blockNumber - 1),
    account(sponsor, edgeReceipt.blockNumber),
    account(child, edgeReceipt.blockNumber),
    account(seed, edgeReceipt.blockNumber - 1),
    account(seed, edgeReceipt.blockNumber),
  ]);
  check(
    BigInt(p0.limit) - BigInt(p1.limit) === principal &&
      c1.limit === principal &&
      c1.parent === sponsor &&
      c1.depth === 2n &&
      s0.limit === s1.limit,
    "Stage-3 edge did not conserve existing capacity",
  );
  const offered = await send(
    "offer",
    wallet,
    diamond,
    abi.encodeFunctionData("offer", [
      child,
      principal,
      term,
      premium,
      initial.expiry,
      app,
    ]),
  );
  const offer = emitted(offered, diamond, "Offered");
  check(
    offer.sponsor === sponsor &&
      offer.borrower === child &&
      offer.applicationId === app &&
      offer.principal === principal &&
      offer.interest === premium &&
      offer.term === BigInt(term) &&
      offer.expiresAt === BigInt(initial.expiry),
    "Unexpected offer",
  );
  await send(
    "reserve",
    borrower,
    diamond,
    abi.encodeFunctionData("fundSchedule", [offer.offerId]),
    3n * HBAR,
  );
  await send(
    "approve",
    borrower,
    token,
    erc.encodeFunctionData("approve", [diamond, principal + premium]),
  );
  const draw = await send(
    "borrow",
    borrower,
    diamond,
    abi.encodeFunctionData("borrow", [offer.offerId, premium]),
  );
  const opened = emitted(draw, diamond, "Borrowed"),
    scheduled = emitted(draw, diamond, "Scheduled"),
    loanId = opened.loanId;
  const paid = await send(
    "repay",
    borrower,
    diamond,
    abi.encodeFunctionData("repay", [loanId]),
  );
  const closed = emitted(paid, diamond, "Repaid");
  check(
    opened.principal === principal &&
      closed.loanId === loanId &&
      closed.principal === principal &&
      closed.protocolPremium === 80n &&
      closed.delegationPremium === 20n &&
      closed.earnedAdded === 40n,
    "Unexpected loan accounting",
  );
  const after = await account(child, paid.blockNumber),
    before = await account(child, draw.blockNumber - 1);
  check(
    after.parent === sponsor &&
      after.depth === 2n &&
      after.activeLoan === 0n &&
      after.debt === 0n &&
      BigInt(after.earned) - BigInt(before.earned) === 40n,
    "Child credit did not settle",
  );
  const loan = await product
    .getFunction("loan")
    .staticCall(loanId, { blockTag: paid.blockNumber });
  check(
    loan.status === 2n &&
      loan.schedule === scheduled.schedule &&
      loan.payer === scheduled.payer &&
      loan.sponsor === sponsor &&
      loan.treasury === seed,
    "Unexpected closed loan",
  );
  const claims = paid.logs
    .filter(
      (l) =>
        getAddress(l.address) === diamond &&
        l.topics[0] === abi.getEvent("PremiumAccrued")!.topicHash,
    )
    .map((l) => abi.parseLog(l)!.args);
  check(
    claims.length === 2 &&
      claims.some(
        (c) =>
          c.loanId === loanId && c.recipient === sponsor && c.amount === 20n,
      ) &&
      claims.some(
        (c) => c.loanId === loanId && c.recipient === seed && c.amount === 40n,
      ),
    "Incorrect premium recipients",
  );
  const payerAccount = await read<{ contract_id: string; evm_address: string }>(
    "/contracts/" + scheduled.payer,
  );
  check(
    payerAccount && getAddress(payerAccount.evm_address) === scheduled.payer,
    "Missing Mirror schedule payer binding",
  );
  const scheduleId = "0.0." + BigInt(scheduled.schedule);
  const nativeSchedule = await read<{
    schedule_id: string;
    payer_account_id: string;
    creator_account_id: string;
    expiration_time: string;
    deleted: boolean;
    wait_for_expiry: boolean;
  }>("/schedules/" + scheduleId);
  check(
    nativeSchedule?.schedule_id === scheduleId &&
      nativeSchedule.payer_account_id === payerAccount.contract_id &&
      nativeSchedule.creator_account_id === who.id &&
      nativeSchedule.expiration_time ===
        String(scheduled.expiry) + ".000000000" &&
      nativeSchedule.wait_for_expiry &&
      !nativeSchedule.deleted,
    "Native scheduled execution differs from the booked loan",
  );
  check(
    (await usdc
      .getFunction("allowance")
      .staticCall(child, diamond, { blockTag: paid.blockNumber })) === 0n,
    "Repayment left an allowance",
  );
  const publicReceipts = [],
    books: Book[] = [];
  const link = { loanId: String(loanId) };
  for (const { step, by, receipt } of receipts) {
    const { parent: receiptRow, rows } = await nativeRows(receipt);
    const payer = by === sponsor ? nativeSponsor : who.id;
    const b = {
      transactionId: receiptRow.transaction_id,
      nonce: 0,
      timestamp: receiptRow.consensus_timestamp,
      payer,
      seller: "network",
      counterparty: "in-house" as const,
    };
    books.push(
      book("network", { ...b, amount: receiptRow.charged_tx_fee }, link),
    );
    publicReceipts.push({
      step,
      hash: receipt.hash,
      block: receipt.blockNumber,
      gas: String(receipt.gasUsed),
      ...b,
      feeTinybars: receiptRow.charged_tx_fee,
    });
    if (step === "reserve" || step === "borrow") {
      const from = step === "reserve" ? who.id : vault,
        to = step === "reserve" ? vault : payerAccount.contract_id;
      check(
        receiptRow.transfers.some(
          (t) => t.account === to && t.amount === Number(reserve),
        ),
        "Missing HBAR reserve movement",
      );
      books.push(
        book(
          "reserve",
          { ...b, payer: from, seller: to, amount: Number(reserve) },
          link,
        ),
      );
    }
    if (step === "borrow" || step === "repay") {
      const borrowing = step === "borrow",
        from = borrowing ? vault : who.id,
        to = borrowing ? who.id : vault;
      const leg = confirmedTokenLeg(rows, from, to, borrowing ? 1000 : 1100);
      const e = {
        ...b,
        transactionId: leg.transaction_id,
        nonce: leg.nonce,
        timestamp: leg.consensus_timestamp,
        payer: from,
        seller: to,
      };
      if (borrowing) books.push(book("draw", { ...e, amount: 1000 }, link));
      else
        books.push(
          book("principal", { ...e, amount: 1000 }, link),
          book(
            "sponsor",
            { ...e, amount: 20, beneficiary: nativeSponsor },
            link,
          ),
          book("retained", { ...e, amount: 40, beneficiary: nativeSeed }, link),
          book("earned", { ...e, amount: 40, beneficiary: who.id }, link),
        );
    }
  }
  const wallets = {
    [nativeSeed]: seed,
    [nativeSponsor]: sponsor,
    [who.id]: child,
    [vault]: diamond,
    [payerAccount.contract_id]: scheduled.payer as string,
  };
  async function cash(at: number) {
    const pairs = await Promise.all(
      Object.entries(wallets).map(async ([native, address]) => {
        const hbar = await rpc.getBalance(address, at);
        const beforePayerCreation =
          native === payerAccount!.contract_id && at < draw.blockNumber;
        if (beforePayerCreation)
          check(
            hbar === 0n && (await rpc.getCode(address, at)) === "0x",
            "Schedule payer existed before draw",
          );
        const units = beforePayerCreation
          ? 0n
          : await usdc
              .getFunction("balanceOf")
              .staticCall(address, { blockTag: at });
        check(
          hbar % 10000000000n === 0n &&
            hbar / 10000000000n <= BigInt(Number.MAX_SAFE_INTEGER) &&
            units <= BigInt(Number.MAX_SAFE_INTEGER),
          "Invalid historical cash observation",
        );
        return [
          native,
          { HBAR: Number(hbar / 10000000000n), USDC: Number(units) },
        ] as const;
      }),
    );
    return Object.fromEntries(pairs);
  }
  const openingBlock = receipts[0]!.receipt.blockNumber - 1,
    closingBlock = paid.blockNumber;
  const opening = await cash(openingBlock),
    closing = await cash(closingBlock);
  const windowNet = replayBooks(books, opening, closing);
  const cashWindow = { openingBlock, closingBlock, opening, closing };
  const proof = await read<{ transactions: Native[] }>(
    "/transactions/" + initial.premiumGrant,
  );
  const { leg: grant, donor: grantPayer } = inHousePremiumGrant(
    proof!.transactions,
    who.id,
  );
  const prefundBooks = [
    book(
      "prefund",
      {
        payer: grantPayer,
        seller: who.id,
        beneficiary: grantPayer,
        amount: 100,
        counterparty: "in-house",
        transactionId: grant.transaction_id,
        nonce: grant.nonce,
        timestamp: grant.consensus_timestamp,
      },
      link,
    ),
  ];
  const repayReceipt = publicReceipts.find(
    (receipt) => receipt.step === "repay",
  );
  check(repayReceipt, "Missing repayment settlement");
  const outcome = {
    v: 1,
    type: "outcome",
    id: "hedera-296:11737004:loan-" + String(loanId) + ":repaid",
    loanId: String(loanId),
    applicationId: app,
    body: {
      diamond: vault,
      state: "repaid",
      affiliation: "in-house",
      sponsor: nativeSponsor,
      borrower: who.id,
      token: asset,
      principalBaseUnits: String(principal),
      interestBaseUnits: String(premium),
      earnedCreditBaseUnits: "40",
      cashClaimsBaseUnits: "60",
      sponsorClaimBaseUnits: "20",
      treasuryClaimBaseUnits: "40",
      settlementReceipt: repayReceipt.timestamp,
    },
  };
  const report = {
    outcome,
    offerId: String(offer.offerId),
    loanId: String(loanId),
    schedule: scheduled.schedule,
    nativeSchedule,
    payer: scheduled.payer,
    due: String(loan.due),
    name: childName(who.id),
    affiliation: "in-house",
    nativeGrant: {
      payer: grantPayer,
      recipient: who.id,
      amount: 100,
      transactionId: grant.transaction_id,
      consensus: grant.consensus_timestamp,
    },
    cashWindow,
    feesSpentTinybars: String(feesSpent),
    activation: {
      transactionId: ref,
      creditedTinybars: String(credited),
      fundingFeeTinybars: String(activationFee),
    },
    treasuryNetUSDC: 40 - (grantPayer === nativeSeed ? 100 : 0),
    fundingAccountNetUSDC: grantPayer === "0.0.10499114" ? -100 : 0,
    sponsorNetUSDC: 20 - (grantPayer === nativeSponsor ? 100 : 0),
    sponsorClaimUnits: 20,
    treasuryClaimUnits: 40,
    earnedUnits: 40,
    borrowerInterestUnits: 100,
    receipts: publicReceipts,
    books,
    windowNet,
    prefundBooks,
    prefundNet: replayBooks(prefundBooks),
  };
  await record(dir, "evidence", report);
  console.log(json(report));
}
if (import.meta.main)
  main().catch((e) => {
    const msg = e instanceof Error ? e.message : "";
    console.error(
      msg.length > 0 &&
        msg.length < 180 &&
        !/0x[0-9a-f]{66}|payload|privateKey/i.test(msg)
        ? msg
        : "Stage-3 request failed; reconcile the private transaction journal before retrying.",
    );
    process.exitCode = 1;
  });
