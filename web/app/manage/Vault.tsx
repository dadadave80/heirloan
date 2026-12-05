"use client";

import { useEffect, useState, type FormEvent } from "react";
import { encodeAbiParameters, encodeFunctionData, erc20Abi, formatUnits, getAddress, toEventSelector, type Address } from "viem";
import { heirloanAbi } from "../../generated/heirloan";
import { asset, client, product } from "../../lib/borrower";
import { money, parseMoney, readAddress } from "../../lib/manage";
import { useManageWallet } from "./Wallet";
import styles from "./manage.module.css";

const labels = {
  deposit: "Deposit test USDC",
  mint: "Mint shares",
  approve: "Approve shares",
  withdraw: "Withdraw test USDC",
  redeem: "Redeem shares",
  claim: "Claim premiums",
} as const;
type Operation = keyof typeof labels;

const shareUnits = (value: bigint) => formatUnits(value, 6) + " shares";
const approvalEvent = toEventSelector("Approval(address,address,uint256)");
const approvalResult = encodeAbiParameters([{ type: "bool" }], [true]);

type Balances = {
  key: string;
  shares: bigint;
  limit: bigint;
  cash: bigint;
  allowance: bigint;
  claim: bigint;
};

export default function Vault() {
  const { account, busy, revision, send } = useManageWallet();
  const [operation, setOperation] = useState<Operation>("deposit");
  const [ownerInput, setOwner] = useState("");
  const [receiverInput, setReceiver] = useState("");
  const [spenderInput, setSpender] = useState("");
  const [amount, setAmount] = useState("");
  const [balances, setBalances] = useState<Balances>();
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");

  const entering = operation === "deposit" || operation === "mint";
  const exiting = operation === "withdraw" || operation === "redeem";
  const inShares = operation === "mint" || operation === "redeem" || operation === "approve";
  let owner: Address | undefined = account;
  let receiver: Address | undefined = account;
  let spender: Address | undefined = account;
  let inputError = "";
  try {
    if (exiting && ownerInput.trim()) owner = readAddress(ownerInput);
    if (operation !== "approve" && receiverInput.trim()) receiver = readAddress(receiverInput);
    if (operation === "approve" && spenderInput.trim()) spender = readAddress(spenderInput);
    if (receiver === product) throw Error("Use a receiver other than the vault contract.");
  } catch (error) {
    inputError = error instanceof Error ? error.message : "Check the account addresses.";
  }
  let quantity: bigint | undefined;
  if (operation !== "claim" && amount.trim()) {
    try {
      quantity = parseMoney(amount, operation === "approve");
    } catch {
      inputError ||= "Enter a supported " + (inShares ? "share" : "test USDC") + " amount with up to six decimal places.";
    }
  }

  const key = [account, owner, receiver, spender, operation, revision].join("/");
  const current = balances?.key === key ? balances : undefined;
  useEffect(() => {
    if (!account || !owner || !receiver || !spender) return;
    let disposed = false;
    setReadError("");
    async function read() {
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      const vault = { address: product, abi: heirloanAbi, blockNumber } as const;
      const token = { address: asset, abi: erc20Abi, blockNumber } as const;
      const [actualAsset, shares, limit, cash, allowance, claim] = await Promise.all([
        client.readContract({ ...vault, functionName: "asset" }),
        client.readContract({ ...vault, functionName: "balanceOf", args: [entering ? receiver! : owner!] }),
        entering ? client.readContract({ ...vault, functionName: operation === "mint" ? "maxMint" : "maxDeposit", args: [receiver!] })
          : exiting ? client.readContract({ ...vault, functionName: operation === "redeem" ? "maxRedeem" : "maxWithdraw", args: [owner!] })
          : 0n,
        entering ? client.readContract({ ...token, functionName: "balanceOf", args: [account!] }) : 0n,
        entering ? client.readContract({ ...token, functionName: "allowance", args: [account!, product] })
          : client.readContract({ ...vault, functionName: "allowance", args: [owner!, spender!] }),
        client.readContract({ ...vault, functionName: "claimable", args: [account!] }),
      ]);
      if (getAddress(actualAsset) !== asset) throw Error("The vault settlement token does not match test USDC.");
      if (!disposed) setBalances({ key, shares, limit, cash, allowance, claim });
    }
    void read().catch((error) => {
      if (!disposed) setReadError(error instanceof Error ? error.message.split("\n")[0] : "Vault state is unavailable.");
    });
    return () => { disposed = true; };
  }, [account, owner, receiver, spender, operation, key, entering, exiting]);

  let blocked = inputError;
  if (!blocked) {
    if (!account) blocked = "Connect a wallet on Hedera testnet.";
    else if (operation === "approve" && !spenderInput.trim()) blocked = "Enter the approved share spender’s address.";
    else if (!current) blocked = readError || "Reading confirmed vault balances…";
    else if (entering && current.limit === 0n) blocked = "The receiver is not enabled for vault deposits.";
    else if (exiting && current.limit === 0n) blocked = "The owner has no shares available to withdraw.";
    else if (operation === "claim" && current.claim === 0n) blocked = "This wallet has no premiums to claim.";
    else if (operation !== "claim" && quantity === undefined) blocked = "Enter the amount for this action.";
    else if (quantity !== undefined) {
      if ((entering || exiting) && quantity > current.limit) blocked = "The amount exceeds the vault limit for this account.";
      else if (entering && quantity > current.cash) blocked = "The connected wallet has insufficient test USDC.";
      else if (exiting && owner !== account && quantity > current.allowance) blocked = "The share owner must approve this wallet for the requested amount.";
    }
  }
  const needsApproval = Boolean(!blocked && entering && current && quantity !== undefined && current.allowance !== quantity);
  const actionLabel = needsApproval ? "Approve exact test USDC" : labels[operation];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked || !receiver || !owner || !spender || !current) return;
    setActionError("");
    try {
      if (operation === "claim") {
        await send({
          label: labels.claim,
          data: encodeFunctionData({ abi: heirloanAbi, functionName: "claim", args: [receiver] }),
          expectedEvent: toEventSelector("Claimed(address,address,uint256)"),
        });
      } else if (quantity !== undefined && needsApproval) {
        await send({
          to: asset,
          label: actionLabel,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [product, quantity] }),
          expectedEvent: approvalEvent,
          expectedResult: approvalResult,
        });
      } else if (quantity !== undefined && (operation === "deposit" || operation === "mint")) {
        await send({
          label: labels[operation],
          data: encodeFunctionData({ abi: heirloanAbi, functionName: operation, args: [quantity, receiver] }),
          expectedEvent: toEventSelector("Deposit(address,address,uint256,uint256)"),
        });
      } else if (quantity !== undefined && (operation === "withdraw" || operation === "redeem")) {
        await send({
          label: labels[operation],
          data: encodeFunctionData({ abi: heirloanAbi, functionName: operation, args: [quantity, receiver, owner] }),
          expectedEvent: toEventSelector("Withdraw(address,address,address,uint256,uint256)"),
        });
      } else if (quantity !== undefined && operation === "approve") {
        await send({
          label: labels.approve,
          data: encodeFunctionData({ abi: heirloanAbi, functionName: "approve", args: [spender, quantity] }),
          expectedEvent: approvalEvent,
          expectedResult: approvalResult,
        });
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The vault transaction failed.");
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="vault-heading">
      <h2 id="vault-heading">Seed vault</h2>
      <form onSubmit={submit}>
        <fieldset disabled={busy || !account}>
          <label>Vault action
            <select value={operation} onChange={(event) => {
              setOperation(event.target.value as Operation);
              setAmount("");
              setOwner("");
              setReceiver("");
              setSpender("");
              setActionError("");
            }}>
              {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {operation !== "claim" && <label>{inShares ? "Amount (shares)" : "Amount (test USDC)"}<input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" required /></label>}
          {operation === "approve" ? (
            <>
              <label>Share spender address<input value={spenderInput} onChange={(event) => setSpender(event.target.value)} autoComplete="off" spellCheck={false} required /></label>
              <p className={styles.hint}>This allowance lets the spender withdraw or redeem your shares. Enter zero to revoke it.</p>
            </>
          ) : (
            <div className={styles.fields}>
              {exiting && <label>Share owner address (optional)<input value={ownerInput} onChange={(event) => setOwner(event.target.value)} placeholder={account} autoComplete="off" spellCheck={false} /></label>}
              <label>Receiver address (optional)<input value={receiverInput} onChange={(event) => setReceiver(event.target.value)} placeholder={account} autoComplete="off" spellCheck={false} /></label>
            </div>
          )}
          {current && <dl className={styles.ledger} aria-live="polite">
            {operation !== "claim" && <div><dt>{entering ? "Receiver shares" : "Owner shares"}</dt><dd>{shareUnits(current.shares)}</dd></div>}
            {entering && <><div><dt>Wallet balance</dt><dd>{money(current.cash)}</dd></div><div><dt>Vault USDC allowance</dt><dd>{money(current.allowance)}</dd></div></>}
            {exiting && <div><dt>Available to withdraw</dt><dd>{money(current.limit)}</dd></div>}
            {(operation === "approve" || (exiting && owner !== account)) && <div><dt>Share allowance</dt><dd>{shareUnits(current.allowance)}</dd></div>}
            {operation === "claim" && <div><dt>Claimable premiums</dt><dd>{money(current.claim)}</dd></div>}
          </dl>}
          <p className={styles.hint} id="vault-action-help" aria-live="polite">{blocked || (needsApproval ? "Approve only the amount entered. The vault action becomes available after approval confirms." : "The wallet will show this transaction for approval.")}</p>
          <button className={styles.primary} type="submit" disabled={Boolean(blocked) || busy} aria-describedby="vault-action-help">{actionLabel}</button>
        </fieldset>
      </form>
      {actionError && <p role="alert" className={styles.error}>{actionError}</p>}
    </section>
  );
}
