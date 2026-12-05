"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  BaseError, ContractFunctionRevertedError, createWalletClient, custom, formatUnits, getAddress,
  isAddress, isHash, isHex, type Address, type EIP1193Provider, type Hash, type Hex,
  type TransactionReceipt,
} from "viem";
import { getContractError } from "viem/utils";
import { hederaTestnet } from "viem/chains";
import { asset, client, product, requireWallet } from "../../lib/borrower";
import { heirloanAbi } from "../../generated/heirloan";
import { money } from "../../lib/manage";
import styles from "./manage.module.css";

type Intent = {
  data: Hex;
  to?: Address;
  value?: bigint;
  label: string;
  expectedEvent?: Hex;
  expectedResult?: Hex;
};
type Pending = {
  hash: Hash;
  account: Address;
  to: Address;
  data: Hex;
  value: string;
  label: string;
  expectedEvent?: Hex;
};
type Connected = Address | undefined;
type WalletContext = {
  account: Connected;
  busy: boolean;
  revision: number;
  send(intent: Intent): Promise<TransactionReceipt>;
};
const Wallet = createContext<WalletContext | null>(null);
const storageKey = "heirloan:manage:296:" + product;

export function useManageWallet() {
  const wallet = useContext(Wallet);
  if (!wallet) throw Error("Missing management wallet.");
  return wallet;
}

type Injected = EIP1193Provider & {
  on?: (event: string, handler: () => void) => void;
  removeListener?: (event: string, handler: () => void) => void;
};
const provider = () => (window as Window & { ethereum?: Injected }).ethereum;

function previousTransaction(): Pending | null {
  try {
    const p = JSON.parse(localStorage.getItem(storageKey) ?? "null") as Pending | null;
    if (p && isHash(p.hash) && isAddress(p.account) && isAddress(p.to) &&
        isHex(p.data) && /^\d{1,78}$/.test(p.value) &&
        typeof p.label === "string" && p.label.length <= 100 &&
        (p.expectedEvent === undefined || isHash(p.expectedEvent))) return p;
  } catch {
    // Wallet operation is still available if browser storage is disabled.
  }
  return null;
}

function errorText(error: unknown) {
  if (error instanceof BaseError) return error.shortMessage;
  return error instanceof Error ? error.message : "The wallet operation failed.";
}

export function ManageWallet({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<Connected>();
  const [chain, setChain] = useState("");
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState(false);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [receipts, setReceipts] = useState<{ hash: Hash; label: string; account: Address }[]>([]);
  const lock = useRef(false);
  const active = useRef<Pending | null>(null);
  const identified = useRef(0);
  const account = chain === "0x128" ? address : undefined;

  function track(next: Pending | null) {
    active.current = next;
    setPending(next);
    try {
      if (next) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
    } catch {
      // Keep tracking the transaction in this tab when storage is unavailable.
    }
  }

  async function identify(wallet: Injected) {
    const version = ++identified.current;
    try {
      const [addresses, network] = await Promise.all([
        wallet.request({ method: "eth_accounts" }),
        wallet.request({ method: "eth_chainId" }),
      ]);
      if (version !== identified.current) return;
      setAddress(addresses[0] ? getAddress(addresses[0]) : undefined);
      setChain(network.toLowerCase());
    } catch (error) {
      if (version === identified.current) {
        setAddress(undefined);
        setChain("");
        throw error;
      }
    }
  }

  useEffect(() => {
    active.current = previousTransaction();
    setPending(active.current);
    const wallet = provider();
    if (!wallet) {
      setReady(true);
      return;
    }
    let mounted = true;
    const refresh = () => {
      setReady(false);
      setAddress(undefined);
      setChain("");
      void identify(wallet)
        .catch((error) => { if (mounted) setMessage(errorText(error)); })
        .finally(() => { if (mounted) setReady(true); });
    };
    refresh();
    wallet.on?.("accountsChanged", refresh);
    wallet.on?.("chainChanged", refresh);
    return () => {
      mounted = false;
      identified.current++;
      wallet.removeListener?.("accountsChanged", refresh);
      wallet.removeListener?.("chainChanged", refresh);
    };
  }, []);

  async function connect(switchNetwork: boolean) {
    if (lock.current || !ready) return;
    lock.current = true;
    setWorking(true);
    setMessage("");
    try {
      const wallet = provider();
      if (!wallet) throw Error("Open this page in a browser with a Hedera-compatible EVM wallet.");
      if (switchNetwork) {
        await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x128" }] });
      } else {
        await wallet.request({ method: "eth_requestAccounts" });
      }
      await identify(wallet);
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setWorking(false);
      lock.current = false;
    }
  }

  async function settle(entry: Pending) {
    let receipt: TransactionReceipt;
    let tx;
    try {
      receipt = await client.waitForTransactionReceipt({ hash: entry.hash, timeout: 45_000 });
      tx = await client.getTransaction({ hash: receipt.transactionHash });
    } catch {
      throw Error("The transaction was sent. Check its receipt before trying again.");
    }
    track(null);
    setRevision((prior) => prior + 1);
    if (receipt.status !== "success")
      throw Error("The transaction reverted. Review its receipt before trying again.");
    if (!tx.to || getAddress(tx.from) !== getAddress(entry.account) ||
        getAddress(tx.to) !== getAddress(entry.to) ||
        tx.input.toLowerCase() !== entry.data.toLowerCase() || tx.value !== BigInt(entry.value) ||
        (entry.expectedEvent && !receipt.logs.some((log) =>
          getAddress(log.address) === getAddress(entry.to) &&
          log.topics[0]?.toLowerCase() === entry.expectedEvent?.toLowerCase())))
      throw Error("The mined transaction differs from the requested action.");
    setReceipts((prior) => [
      { hash: receipt.transactionHash, label: entry.label, account: entry.account },
      ...prior,
    ].slice(0, 5));
    return receipt;
  }

  async function send(intent: Intent) {
    if (lock.current || active.current) throw Error("Check the pending receipt before sending another transaction.");
    if (!provider() || !account) throw Error("Connect a wallet on Hedera testnet.");
    lock.current = true;
    setWorking(true);
    setMessage("");
    try {
      const wallet = provider()!;
      const verify = async () => requireWallet(
        await wallet.request({ method: "eth_chainId" }),
        await wallet.request({ method: "eth_accounts" }),
        account,
      );
      await verify();
      const [chainId, settlementAsset] = await Promise.all([
        client.getChainId(),
        client.readContract({ address: product, abi: heirloanAbi, functionName: "asset" }),
      ]);
      if (chainId !== 296 || getAddress(settlementAsset) !== asset)
        throw Error("Could not verify the Hedera testnet deployment.");
      const to = intent.to ?? product;
      const value = intent.value ?? 0n;
      const call = { account, data: intent.data, to, value };
      let simulation: Awaited<ReturnType<typeof client.call>>;
      try {
        simulation = await client.call(call);
      } catch (error) {
        if (error instanceof BaseError) {
          const cause = getContractError(error, {
            abi: heirloanAbi, address: to, functionName: intent.label, sender: account, args: [],
          }).cause;
          if (cause instanceof ContractFunctionRevertedError) throw Error(cause.shortMessage);
        }
        throw error;
      }
      if (intent.expectedResult && simulation.data !== intent.expectedResult)
        throw Error("The token did not confirm the requested operation during simulation.");
      await verify();
      const hash = await createWalletClient({
        chain: hederaTestnet, transport: custom(wallet),
      }).sendTransaction(call);
      const entry = {
        hash, account, to, data: intent.data, value: value.toString(),
        label: intent.label, expectedEvent: intent.expectedEvent,
      };
      track(entry);
      return await settle(entry);
    } catch (error) {
      const reason = errorText(error);
      setMessage(reason);
      throw Error(reason);
    } finally {
      setWorking(false);
      lock.current = false;
    }
  }

  async function checkReceipt() {
    if (lock.current || !active.current) return;
    lock.current = true;
    setWorking(true);
    setMessage("");
    try {
      await settle(active.current);
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setWorking(false);
      lock.current = false;
    }
  }

  return (
    <Wallet.Provider value={{ account, busy: working || Boolean(pending), revision, send }}>
      <section className={styles.wallet} aria-label="Wallet connection">
        <div>
          <strong>{account ? "Connected wallet" : address ? "Wrong network" : "Wallet disconnected"}</strong>
          <p className={styles.hint}>{address ?? "Connect a Hedera testnet wallet to sign actions."}</p>
        </div>
        {!account && <button type="button" onClick={() => connect(Boolean(address))} disabled={!ready || working}>
          {address ? "Switch to Hedera testnet" : "Connect wallet"}
        </button>}
      </section>
      <div className={styles.workspace}>
        <div>{children}</div>
        <aside aria-label="Account balances and receipts">
          <Balances account={account} revision={revision} />
          <section className={styles.panel} aria-labelledby="manage-receipts">
            <h2 id="manage-receipts">Transaction receipts</h2>
            {pending && (
              <div role="status">
                <p><a href={"https://hashscan.io/testnet/transaction/" + pending.hash}>{pending.label} pending</a></p>
                <button type="button" onClick={checkReceipt} disabled={working}>Check transaction receipt</button>
              </div>
            )}
            {message && <p className={styles.error} role="alert">{message}</p>}
            {receipts.filter((r) => r.account === account).map((r) => (
              <p key={r.hash}><a href={"https://hashscan.io/testnet/transaction/" + r.hash}>{r.label} receipt</a></p>
            ))}
            {!pending && !message && !receipts.some((r) => r.account === account) &&
              <p className={styles.hint}>Confirmed wallet actions appear here.</p>}
          </section>
        </aside>
      </div>
    </Wallet.Provider>
  );
}

function Balances({ account, revision }: { account: Connected; revision: number }) {
  const [row, setRow] = useState<{ account: Address; limit: bigint; outgoing: bigint; base: bigint; claim: bigint }>();
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    setUnavailable(false);
    if (!account) return;
    let current = true;
    void (async () => {
      try {
        const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
        const contract = { address: product, abi: heirloanAbi, blockNumber } as const;
        const [credit, claim] = await Promise.all([
          client.readContract({ ...contract, functionName: "account", args: [account] }),
          client.readContract({ ...contract, functionName: "claimable", args: [account] }),
        ]);
        if (current) setRow({ account, limit: credit.limit, outgoing: credit.outgoing, base: credit.base, claim });
      } catch {
        if (current) setUnavailable(true);
      }
    })();
    return () => { current = false; };
  }, [account, revision]);

  return (
    <section className={styles.summary} aria-labelledby="manage-balances">
      <h2 id="manage-balances">Account balances</h2>
      {account && row?.account === account && !unavailable ? (
        <dl className={styles.ledger}>
          <div><dt>Credit limit</dt><dd>{money(row.limit)}</dd></div>
          <div><dt>Delegated credit</dt><dd>{money(row.outgoing)}</dd></div>
          <div><dt>Vault shares</dt><dd>{formatUnits(row.base, 6)} shares</dd></div>
          <div><dt>Claimable premiums</dt><dd>{money(row.claim)}</dd></div>
        </dl>
      ) : (
        <p className={styles.hint}>{!account ? "Connect your wallet to read balances." : unavailable ? "Could not read balances. Reload to try again." : "Reading confirmed balances…"}</p>
      )}
    </section>
  );
}
