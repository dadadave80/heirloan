"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getAddress, type Address, type EIP1193Provider } from "viem";

const disconnectKey = "heirloan:wallet-disconnected";
let disconnectedInDocument: boolean | undefined;

function injectedWallet() {
  return (window as Window & { ethereum?: EIP1193Provider }).ethereum;
}

function isDisconnected() {
  try {
    return disconnectedInDocument === true || localStorage.getItem(disconnectKey) === "1";
  } catch {
    // With storage blocked, each document requires a deliberate connection.
    return disconnectedInDocument ?? true;
  }
}

function setDisconnected(disconnected: boolean) {
  disconnectedInDocument = disconnected;
  try {
    if (disconnected) localStorage.setItem(disconnectKey, "1");
    else localStorage.removeItem(disconnectKey);
    disconnectedInDocument = undefined;
  } catch {}
  window.dispatchEvent(new Event(disconnectKey));
}

function subscribe(listener: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === disconnectKey || event.key === null) listener();
  }
  window.addEventListener(disconnectKey, listener);
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", listener);
  return () => {
    window.removeEventListener(disconnectKey, listener);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", listener);
  };
}

export function signingWallet(): Pick<EIP1193Provider, "request"> {
  const wallet = injectedWallet();
  if (!wallet) throw Error("Open this page in a browser with a Hedera-compatible EVM wallet.");
  return {
    request: new Proxy(wallet.request, {
      apply(target, _receiver, args) {
        if (isDisconnected()) throw Error("Connect a wallet on Hedera testnet.");
        return Reflect.apply(target, wallet, args);
      },
    }),
  };
}

type Identity = { address?: Address; chain: string };

async function readIdentity(wallet: EIP1193Provider): Promise<Identity> {
  const [addresses, chain] = await Promise.all([
    wallet.request({ method: "eth_accounts" }),
    wallet.request({ method: "eth_chainId" }),
  ]);
  return { address: addresses[0] ? getAddress(addresses[0]) : undefined, chain: chain.toLowerCase() };
}

export function useWalletSession() {
  const disconnected = useSyncExternalStore(subscribe, isDisconnected, () => false);
  const [identity, setIdentity] = useState<Identity>();
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const sequence = useRef(0);

  useEffect(() => {
    const wallet = injectedWallet();
    if (!wallet || disconnected) {
      setIdentity(undefined);
      setReady(true);
      return;
    }
    function refresh() {
      const version = ++sequence.current;
      setIdentity(undefined);
      setReady(false);
      void readIdentity(wallet!).then((next) => {
        if (version === sequence.current && !isDisconnected()) {
          setIdentity(next);
          setError("");
        }
      }).catch(() => {
        if (version === sequence.current) setError("Wallet details are unavailable.");
      }).finally(() => {
        if (version === sequence.current) setReady(true);
      });
    }
    refresh();
    wallet.on?.("accountsChanged", refresh);
    wallet.on?.("chainChanged", refresh);
    return () => {
      sequence.current++;
      wallet.removeListener?.("accountsChanged", refresh);
      wallet.removeListener?.("chainChanged", refresh);
    };
  }, [disconnected]);

  async function request(switchNetwork: boolean) {
    if (lock.current || !ready) return;
    lock.current = true;
    setWorking(true);
    setError("");
    try {
      const wallet = injectedWallet();
      if (!wallet) throw Error("Open this page in a browser with a Hedera-compatible EVM wallet.");
      if (switchNetwork) {
        await signingWallet().request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x128" }] });
      } else {
        const granted = await wallet.request({ method: "eth_requestAccounts" });
        if (!granted[0]) throw Error("The wallet did not grant account access.");
      }
      const next = await readIdentity(wallet);
      if (!next.address) throw Error("The wallet did not grant account access.");
      if (!switchNetwork) setDisconnected(false);
      sequence.current++;
      setIdentity(next);
      setReady(true);
    } catch (cause) {
      setError(cause instanceof Error && cause.message.length <= 180 ? cause.message : "The wallet request did not complete.");
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  function disconnect() {
    if (lock.current) return;
    setDisconnected(true);
    sequence.current++;
    setIdentity(undefined);
    setReady(true);
    setError("");
  }

  const address = disconnected ? undefined : identity?.address;
  const chain = disconnected ? "0x0" : identity?.chain ?? "0x0";
  return {
    address,
    account: chain === "0x128" ? address : undefined,
    chain,
    ready,
    working,
    error,
    connect: () => request(false),
    switchNetwork: () => request(true),
    disconnect,
  };
}
