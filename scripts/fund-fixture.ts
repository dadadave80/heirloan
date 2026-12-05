// Re-estimate a fixture shortfall. The operator unlocks hbar1 through Foundry only when broadcasting.
import {
  bindRequest,
  chainFunding,
  settledFundingDebit,
  fundingFeeCeiling,
} from "./fixture-budget";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  Wallet,
  HDNodeWallet,
  JsonRpcProvider,
  Contract,
  Transaction,
  getAddress,
  id,
  keccak256,
} from "ethers";
import {
  existing,
  record,
  check,
  paddedGas,
  verifyFixtureRoot,
  currentIntent,
  HBAR,
  TINY,
} from "./fixture-transactions";
import { remainingConservation } from "./conservation";
import { publicDiamond, seed } from "./default-fixture";
const admin = "0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd";
const buyer = "0x81529584971717651fF63780c13287a8dC49873a";
const factory = "0xB4706aAf35D64Cc2ab9e67daAC1cad94101280a2",
  token = getAddress("0x0000000000000000000000000000000000068cda");
export const CAP = 50n * HBAR;
export function shortfall(required: bigint, balance: bigint) {
  return required > balance
    ? ((required - balance + TINY - 1n) / TINY) * TINY
    : 0n;
}
export function boundedFunding(spent: bigint, value: bigint, fee: bigint) {
  check(
    spent >= 0n && value > 0n && fee >= 0n && spent + value + fee <= CAP,
    "Combined additional fixture funding exceeds 50 test HBAR",
  );
}
export async function recheckFundingBeforeRelay(
  settledJournalDebit: bigint,
  liveDebit: () => Promise<bigint>,
  value: bigint,
  maxFee: bigint,
  relay: () => Promise<unknown>,
) {
  const observed = await liveDebit();
  boundedFunding(
    observed > settledJournalDebit ? observed : settledJournalDebit,
    value,
    maxFee,
  );
  await relay();
}
export function validateFundingQuote(
  isolated: boolean,
  fresh: boolean,
  gas: bigint,
  price: bigint,
) {
  check(
    gas > 0n && price > 0n && gas * price <= fundingFeeCeiling(isolated, fresh),
    "Funding transaction exceeds its fee bound",
  );
}
export async function signFundingQuote(
  isolated: boolean,
  fresh: boolean,
  recipient: string,
  value: bigint,
  feeLimit: bigint,
  price: bigint,
  nonce: number,
  invoke: (args: string[]) => Promise<string> = invokeFundingSigner,
) {
  validateFundingQuote(isolated, fresh, feeLimit, price);
  return invoke([
    "cast",
    "mktx",
    recipient,
    "--value",
    String(value),
    "--account",
    "hbar1",
    "--from",
    admin,
    "--chain",
    "296",
    "--rpc-url",
    "https://testnet.hashio.io/api",
    "--legacy",
    "--gas-price",
    String(price),
    "--gas-limit",
    String(feeLimit),
    "--nonce",
    String(nonce),
  ]);
}
async function invokeFundingSigner(args: string[]) {
  const proc = Bun.spawn(args, {
    stdin: "inherit",
    stdout: "pipe",
    stderr: "inherit",
  });
  const raw = (await new Response(proc.stdout).text()).trim();
  check((await proc.exited) === 0, "Local funding signature unavailable");
  return raw;
}
type Request = {
  scope: string;
  step: string;
  from: string;
  to: string;
  data: string;
  value: string;
};
type Intent = {
  raw: string;
  hash: string;
  recipient: string;
  value: string;
  feeBound: string;
  request: string;
};
async function main() {
  const ref = process.argv[2];
  check(
    ref && /^[a-f0-9]{64}$/.test(ref),
    "Provide a measured funding-request digest",
  );
  const broadcast = process.argv.includes("--broadcast-testnet");
  if (broadcast)
    check(
      process.env.HEIRLOAN_FIXTURE_HOME,
      "Set the canonical HEIRLOAN_FIXTURE_HOME",
    );
  const base = resolve(process.env.HEIRLOAN_FIXTURE_HOME ?? "."),
    state = join(base, ".env-conservation");
  const req = await existing<Request>(
    join(state, "funding-requests", ref + ".json"),
  );
  check(
    req && id(JSON.stringify(req)).slice(2) === ref,
    "Unknown funding request",
  );
  const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
    batchMaxCount: 1,
  });
  try {
    check((await rpc.getNetwork()).chainId === 296n, "Wrong chain");
    const isolated = getAddress(
      await new Contract(
        factory,
        ["function predict(address,bytes32) view returns(address)"],
        rpc,
      )
        .getFunction("predict")
        .staticCall(seed, id("Heirloan isolated breaker fixture v1")),
    );
    const encrypted = await readFile(join(state, "children.json"), "utf8");
    const root = await Wallet.fromEncryptedJson(
      encrypted,
      await readFile(join(base, ".env-s4-buyer", "password"), "utf8"),
    );
    check(root instanceof HDNodeWallet, "Wrong fixture derivation");
    verifyFixtureRoot(root);
    const path = Array.from(
      { length: 8 },
      (_, i) => root.deriveChild(20 + i).address,
    );
    const conservation =
        req.scope === "conservation-" + publicDiamond.toLowerCase(),
      publicRun = req.scope === "public-" + publicDiamond.toLowerCase(),
      privateRun = req.scope === "isolated-" + isolated.toLowerCase();
    check(conservation || publicRun || privateRun, "Unexpected fixture scope");
    check(
      conservation
        ? req.from === buyer
        : privateRun
          ? req.from === seed
          : [seed, ...path].includes(req.from),
      "Unrelated recipient",
    );
    check(
      req.step === "activate"
        ? publicRun && path.includes(req.from) && req.to === req.from
        : [
            publicRun || conservation ? publicDiamond : isolated,
            token,
            ...(privateRun ? [factory] : []),
          ].includes(req.to),
      "Unrelated fixture target",
    );
    const opFeeBound = bindRequest(
      req,
      conservation ? "conservation" : publicRun ? "public" : "isolated",
      privateRun ? isolated : publicDiamond,
      token,
      factory,
      path,
    );
    const directory = join(state, "funding");
    let spent = 0n;
    for (let i = 0; ; i++) {
      const slot = "fund-" + String(i).padStart(4, "0");
      const prior = await existing<Intent>(join(directory, slot + ".json"));
      if (prior) {
        const parsed = Transaction.from(prior.raw);
        check(
          parsed.from === admin &&
            parsed.chainId === 296n &&
            parsed.hash === prior.hash &&
            parsed.to === prior.recipient &&
            parsed.data === "0x" &&
            parsed.value === BigInt(prior.value) &&
            parsed.gasPrice !== null &&
            parsed.gasLimit * parsed.gasPrice === BigInt(prior.feeBound),
          "Invalid recovered funding record",
        );
        let receipt = await rpc.getTransactionReceipt(prior.hash);
        if (!receipt && !broadcast) {
          console.log(JSON.stringify({ pending: prior.hash }));
          return;
        }
        if (!receipt) {
          check(
            (await rpc.getTransactionCount(admin, "latest")) <= parsed.nonce,
            "Funding nonce superseded or awaiting index; reconcile the original hash",
          );
          if (!(await rpc.getTransaction(prior.hash))) {
            if (prior.recipient === seed) {
              const original = await existing<Request>(
                join(state, "funding-requests", prior.request + ".json"),
              );
              check(
                original &&
                  id(JSON.stringify(original)).slice(2) === prior.request &&
                  original.from === prior.recipient,
                "Original funding request differs",
              );
              if (original.scope === "isolated-" + isolated.toLowerCase()) {
                validateFundingQuote(
                  true,
                  false,
                  parsed.gasLimit,
                  parsed.gasPrice,
                );
              }
            }
            await recheckFundingBeforeRelay(
              spent,
              () => chainFunding(rpc, [seed, buyer, ...path]),
              parsed.value,
              parsed.gasLimit * parsed.gasPrice,
              () => rpc.broadcastTransaction(prior.raw),
            );
          }
          receipt = await rpc.waitForTransaction(prior.hash, 1, 90000);
        }
        check(
          receipt && (receipt.status === 0 || receipt.status === 1),
          "Unconfirmed funding transaction",
        );
        if (receipt.status === 0) {
          spent += BigInt(prior.feeBound);
          console.log(
            JSON.stringify({
              failedFundingHash: prior.hash,
              feeBoundWei: prior.feeBound,
            }),
          );
          continue;
        }
        spent += await settledFundingDebit(
          prior.hash,
          prior.recipient,
          parsed.value,
          receipt.blockNumber,
        );
        if (prior.request === ref) {
          console.log(
            JSON.stringify({
              fundingHash: prior.hash,
              amountWei: prior.value,
              feeWei: String(receipt.fee),
              cumulativeBoundThroughThisReceiptWei: String(spent),
            }),
          );
          return;
        }
        continue;
      }
      check(
        !(await currentIntent(join(state, req.scope), req.step)),
        "Fixture step already signed; reconcile its original hash",
      );
      const price = (await rpc.getFeeData()).gasPrice;
      check(price && price <= 4_000_000_000_000n, "Unexpected gas price");
      let value: bigint;
      let batch: Awaited<ReturnType<typeof remainingConservation>> | undefined;
      if (process.argv.includes("--remaining-conservation")) {
        check(
          conservation && req.from === buyer,
          "Combined funding is limited to the conservation sponsor",
        );
        batch = await remainingConservation(
          rpc,
          root,
          publicDiamond,
          join(state, req.scope),
          req.step,
          price,
          broadcast,
        );
        value = shortfall(BigInt(batch.requiredWei), BigInt(batch.balanceWei));
        console.log(JSON.stringify({ remainingConservation: batch }));
      } else if (req.step === "activate") {
        const q = await fetch(
          "https://testnet.mirrornode.hedera.com/api/v1/accounts/" + req.from,
          { redirect: "error" },
        );
        if (q.ok) {
          console.log("Account already active");
          return;
        }
        check(q.status === 404, "Mirror account lookup unavailable");
        value = TINY;
      } else {
        const estimate = await rpc.estimateGas({
          from: req.from,
          to: req.to,
          data: req.data,
          value: BigInt(req.value),
        });
        const required =
          paddedGas(
            estimate,
            price,
            req.step === "deploy" ? 6_000_000n : 4_000_000n,
          ) *
            price +
          BigInt(req.value);
        check(
          required - BigInt(req.value) <= opFeeBound,
          "Re-estimate or revise the approved fixture fee ceiling",
        );
        value = shortfall(required, await rpc.getBalance(req.from));
      }
      if (value === 0n) {
        console.log("Measured balance covers the operation");
        return;
      }
      const feeLimit = paddedGas(
        await rpc.estimateGas({ from: admin, to: req.from, value }),
        price,
      );
      const chainSpent = await chainFunding(rpc, [seed, buyer, ...path]);
      spent = spent > chainSpent ? spent : chainSpent;
      const accountState = await fetch(
        "https://testnet.mirrornode.hedera.com/api/v1/accounts/" + req.from,
        { redirect: "error", signal: AbortSignal.timeout(10000) },
      );
      check(
        accountState.ok || accountState.status === 404,
        "Unknown recipient activation status",
      );
      validateFundingQuote(
        privateRun,
        accountState.status === 404,
        feeLimit,
        price,
      );
      boundedFunding(spent, value, feeLimit * price);
      console.log(
        JSON.stringify({
          recipient: req.from,
          amountWei: String(value),
          feeBoundWei: String(feeLimit * price),
          alreadySpentWei: String(spent),
          capWei: String(CAP),
        }),
      );
      if (!broadcast) return;
      if (batch)
        check(
          (await rpc.getTransactionCount(buyer, "pending")) ===
            batch.sponsorNonce,
          "Sponsor changed before funding signature",
        );
      const raw = await signFundingQuote(
        privateRun,
        accountState.status === 404,
        req.from,
        value,
        feeLimit,
        price,
        await rpc.getTransactionCount(admin, "pending"),
      );
      const signed = Transaction.from(raw);
      check(
        signed.from === admin &&
          signed.to === req.from &&
          signed.value === value &&
          signed.data === "0x" &&
          signed.chainId === 296n &&
          signed.gasLimit === feeLimit &&
          signed.gasPrice === price,
        "Funding signature differs from request",
      );
      await record(directory, slot, {
        raw,
        hash: keccak256(raw),
        recipient: req.from,
        value: String(value),
        feeBound: String(feeLimit * price),
        request: ref,
        ...(batch ? { batch } : {}),
      });
      i--; // Reconcile the durable winner before consuming the next budget slot.
    }
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
