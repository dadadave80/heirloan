import {
  createPublicClient,
  createWalletClient,
  http,
  custom,
  erc20Abi,
  getAddress,
  zeroAddress,
  encodeFunctionData,
  decodeEventLog,
  type Address,
  type Hash,
  type EIP1193Provider,
  type TransactionReceipt,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { deployment, heirloanAbi } from "../generated/heirloan";
export type Kind = "offer" | "loan";
export type Action = "draw" | "approve" | "repay";
export const asset = getAddress("0x0000000000000000000000000000000000068cda");
const localRpc = process.env.NODE_ENV !== "production"
  ? process.env.NEXT_PUBLIC_HEIRLOAN_RPC
  : undefined;
export const product = getAddress(
  (localRpc && process.env.NEXT_PUBLIC_HEIRLOAN_DIAMOND) || deployment!.diamond,
);
export const client = createPublicClient({
  chain: hederaTestnet,
  transport: http(
    localRpc ?? "https://testnet.hashio.io/api",
    { timeout: 12000, retryCount: 1 },
  ),
});
export function positiveId(value: string) {
  return /^[1-9]\d{0,77}$/.test(value) && BigInt(value) < 2n ** 256n;
}
export type Terms = {
  kind: Kind;
  id: bigint;
  block: bigint;
  borrower: Address;
  sponsor: Address;
  principal: bigint;
  premium: bigint;
  delegation: bigint;
  protocol: bigint;
  state:
    | "Available"
    | "Awaiting schedule funding"
    | "Expired"
    | "Drawn"
    | "Active"
    | "Repaid"
    | "Defaulted"
    | "Past due";
  linkedLoan: bigint;
  deadline: bigint;
  term: bigint;
  balance: bigint;
  allowance: bigint;
  treasury: Address;
};
export async function readTerms(kind: Kind, id: bigint): Promise<Terms | null> {
  if (
    !deployment ||
    deployment.chainId !== 296 ||
    (await client.getChainId()) !== 296
  )
    throw Error("Unable to verify Hedera testnet.");
  const block = await client.getBlock();
  const cfg = {
    address: product,
    abi: heirloanAbi,
    blockNumber: block.number,
  } as const;
  const actualAsset = await client.readContract({
    ...cfg,
    functionName: "asset",
  });
  if (getAddress(actualAsset) !== asset)
    throw Error("Unexpected settlement token.");
  const record =
    kind === "offer"
      ? await client.readContract({
          ...cfg,
          functionName: "offerTerms",
          args: [id],
        })
      : await client.readContract({ ...cfg, functionName: "loan", args: [id] });
  if (record.borrower === zeroAddress) return null;
  const token = {
    address: asset,
    abi: erc20Abi,
    blockNumber: block.number,
  } as const;
  const [balance, allowance] = await Promise.all([
    client.readContract({
      ...token,
      functionName: "balanceOf",
      args: [record.borrower],
    }),
    client.readContract({
      ...token,
      functionName: "allowance",
      args: [record.borrower, product],
    }),
  ]);
  const common = {
    kind,
    id,
    block: block.number,
    borrower: getAddress(record.borrower),
    sponsor: getAddress(record.sponsor),
    treasury: getAddress(record.treasury),
    principal: record.principal,
    balance,
    allowance,
  };
  if ("interest" in record) {
    const delegation = record.interest / 5n;
    return {
      ...common,
      premium: record.interest,
      delegation,
      protocol: record.interest - delegation,
      linkedLoan: record.loanId,
      deadline: record.expiresAt,
      term: record.term,
      state:
        record.loanId !== 0n
          ? "Drawn"
          : block.timestamp >= record.expiresAt
            ? "Expired"
            : record.funder === zeroAddress
              ? "Awaiting schedule funding"
              : "Available",
    };
  }
  const state =
    record.status === 1
      ? block.timestamp < record.due
        ? "Active"
        : "Past due"
      : record.status === 2
        ? "Repaid"
        : record.status === 3
          ? "Defaulted"
          : undefined;
  if (!state) throw Error("Unrecognized loan state.");
  return {
    ...common,
    premium: record.protocolPremium + record.delegationPremium,
    protocol: record.protocolPremium,
    delegation: record.delegationPremium,
    linkedLoan: 0n,
    deadline: record.due,
    term: 0n,
    state,
  };
}
export function actionFor(t: Terms): Action | null {
  if (t.kind === "offer" && t.state === "Available") return "draw";
  if (
    t.kind !== "loan" ||
    t.state !== "Active" ||
    t.balance < t.principal + t.premium
  )
    return null;
  return t.allowance === t.principal + t.premium ? "repay" : "approve";
}
export function actionCall(t: Terms, action: Action) {
  if (actionFor(t) !== action)
    throw Error("Terms or allowance changed. Refresh the loan.");
  if (action === "approve")
    return {
      to: asset,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [product, t.principal + t.premium],
      }),
    };
  if (action === "draw")
    return {
      to: product,
      data: encodeFunctionData({
        abi: heirloanAbi,
        functionName: "borrow",
        args: [t.id, t.premium],
      }),
    };
  return {
    to: product,
    data: encodeFunctionData({
      abi: heirloanAbi,
      functionName: "repay",
      args: [t.id],
    }),
  };
}
export function requireWallet(
  chain: string,
  accounts: readonly Address[],
  borrower: Address,
) {
  if (BigInt(chain) !== 296n)
    throw Error("Switch your wallet to Hedera testnet (chain 296).");
  if (!accounts[0] || getAddress(accounts[0]) !== getAddress(borrower))
    throw Error("Select the borrower account in your wallet.");
}
export async function submit(
  provider: Pick<EIP1193Provider, "request">,
  displayed: Terms,
  action: Action,
): Promise<Hash> {
  const verify = async () =>
    requireWallet(
      await provider.request({ method: "eth_chainId" }),
      await provider.request({ method: "eth_accounts" }),
      displayed.borrower,
    );
  await verify();
  const now = await readTerms(displayed.kind, displayed.id);
  if (
    !now ||
    now.borrower !== displayed.borrower ||
    now.sponsor !== displayed.sponsor ||
    now.principal !== displayed.principal ||
    now.premium !== displayed.premium ||
    now.deadline !== displayed.deadline
  )
    throw Error("Terms changed. Review the refreshed record.");
  const call = actionCall(now, action);
  const simulated = await client.call({ account: now.borrower, ...call });
  if (action === "approve" && simulated.data !== encodeTrue)
    throw Error("The token did not confirm the approval simulation.");
  await verify();
  return createWalletClient({
    chain: hederaTestnet,
    transport: custom(provider),
  }).sendTransaction({ ...call, account: now.borrower, value: 0n });
}
const encodeTrue = "0x" + "0".repeat(63) + "1";
export function receiptOutcome(
  r: TransactionReceipt,
  t: Terms,
  action: Action,
) {
  const call = action === "approve" ? asset : product;
  if (
    r.status !== "success" ||
    getAddress(r.from) !== t.borrower ||
    !r.to ||
    getAddress(r.to) !== call
  )
    throw Error("Transaction failed or the receipt differs from this action.");
  for (const log of r.logs) {
    if (getAddress(log.address) !== call) continue;
    try {
      if (action === "approve") {
        const event = decodeEventLog({
          abi: erc20Abi,
          eventName: "Approval",
          data: log.data,
          topics: log.topics,
        });
        if (
          event.eventName === "Approval" &&
          getAddress(event.args.owner) === t.borrower &&
          getAddress(event.args.spender) === product &&
          event.args.value === t.principal + t.premium
        )
          return { loanId: t.id };
      } else if (action === "draw") {
        const event = decodeEventLog({
          abi: heirloanAbi,
          eventName: "Borrowed",
          data: log.data,
          topics: log.topics,
        });
        if (
          event.eventName === "Borrowed" &&
          getAddress(event.args.borrower) === t.borrower &&
          event.args.offerId === t.id &&
          event.args.principal === t.principal &&
          event.args.protocolPremium + event.args.delegationPremium ===
            t.premium
        )
          return { loanId: event.args.loanId };
      } else {
        const event = decodeEventLog({
          abi: heirloanAbi,
          eventName: "Repaid",
          data: log.data,
          topics: log.topics,
        });
        if (
          event.eventName === "Repaid" &&
          getAddress(event.args.borrower) === t.borrower &&
          event.args.loanId === t.id &&
          event.args.principal === t.principal &&
          event.args.protocolPremium === t.protocol &&
          event.args.delegationPremium === t.delegation &&
          event.args.earnedAdded === t.protocol / 2n
        )
          return { loanId: t.id };
      }
    } catch {
      continue;
    }
  }
  throw Error("Receipt has no matching settlement event.");
}
