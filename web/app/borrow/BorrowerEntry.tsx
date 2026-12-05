"use client";

import { useEffect, useState, type ReactNode } from "react";
import { getAddress, type Address } from "viem";
import { heirloanAbi } from "../../generated/heirloan";
import { asset, client, product } from "../../lib/borrower";
import { useWalletSession } from "../../lib/wallet-session";
import manage from "../manage/manage.module.css";
import styles from "./borrow.module.css";

async function activeLoanFor(account: Address) {
  const [chainId, blockNumber] = await Promise.all([
    client.getChainId(),
    client.getBlockNumber({ cacheTime: 0 }),
  ]);
  if (chainId !== 296) throw Error("Unable to verify Hedera testnet.");
  const contract = { address: product, abi: heirloanAbi, blockNumber } as const;
  const [settlementAsset, accountState] = await Promise.all([
    client.readContract({ ...contract, functionName: "asset" }),
    client.readContract({ ...contract, functionName: "account", args: [account] }),
  ]);
  if (getAddress(settlementAsset) !== asset) throw Error("Unexpected settlement token.");
  return accountState.activeLoan;
}

export default function BorrowerEntry({ children }: { children: ReactNode }) {
  const { address, account, ready, working, error, connect, switchNetwork, disconnect } = useWalletSession();

  return (
    <>
      <section aria-label="Wallet connection" className={manage.wallet}>
        <div>
          <strong>{account ? "Connected wallet" : address ? "Wrong network" : "Wallet disconnected"}</strong>
          <p className={manage.hint}>
            {address ?? "Connect a Hedera testnet wallet to find your active loan."}
          </p>
          {error && <p className={manage.error} role="alert">{error}</p>}
        </div>
        <div className={manage.actions}>
          {!address && <button type="button" onClick={connect} disabled={!ready || working}>Connect wallet</button>}
          {address && !account && <button type="button" onClick={switchNetwork} disabled={working}>Switch to Hedera testnet</button>}
          {address && <button type="button" className={styles.disconnect} onClick={disconnect} disabled={working}>Disconnect wallet</button>}
        </div>
      </section>
      <div className={manage.workspace}>
        <section className={manage.panel} aria-labelledby="lookup-heading">
          <h2 id="lookup-heading">Look up a record</h2>
          {children}
        </section>
        <BorrowingSummary key={account ?? "disconnected"} account={account} />
      </div>
    </>
  );
}

function BorrowingSummary({ account }: { account: Address | undefined }) {
  const [activeLoan, setActiveLoan] = useState<bigint | null>();
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (!account) return;
    let relevant = true;
    void activeLoanFor(account).then(
      (id) => { if (relevant) setActiveLoan(id); },
      () => { if (relevant) setActiveLoan(null); },
    );
    return () => { relevant = false; };
  }, [account, attempt]);

  const checking = account !== undefined && activeLoan === undefined;
  const status = activeLoan === undefined ? "Checking this wallet for an active loan…"
    : activeLoan === null ? "Could not verify the active loan for this wallet."
    : activeLoan === 0n ? "No active loan for this wallet."
    : "Loan " + activeLoan + " is open on Hedera testnet.";

  return (
    <section className={manage.summary} aria-labelledby="next-heading">
      <h2 id="next-heading">{checking ? "Your borrowing" : activeLoan ? "Your active loan" : "Get started"}</h2>
      {account && <p role="status">{status}</p>}
      {activeLoan === null && (
        <p><button type="button" className={manage.secondary} onClick={() => {
          setActiveLoan(undefined);
          retry(attempt + 1);
        }}>Retry account lookup</button></p>
      )}
      {activeLoan ? (
        <a className={styles.next} href={"/borrow/loan/" + activeLoan}>Manage loan {String(activeLoan)}</a>
      ) : !checking && (
        <>
          <p>Request credit using your ENS identity and encrypted testnet keystore.</p>
          <a className={styles.next} href="/apply">Apply for credit</a>
        </>
      )}
    </section>
  );
}
