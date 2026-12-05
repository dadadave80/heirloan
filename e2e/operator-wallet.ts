import { expect, type Page } from "@playwright/test";
import { createPublicClient, http, type Address } from "viem";
import { hederaTestnet } from "viem/chains";

const rpc = process.env.NEXT_PUBLIC_HEIRLOAN_RPC;
if (!rpc || new URL(rpc).protocol !== "http:" || new URL(rpc).hostname !== "127.0.0.1")
  throw Error("Start the local operator chain with bun run test:e2e.");

export const operatorChain = createPublicClient({ chain: hederaTestnet, transport: http(rpc) });

export async function operatorRpc<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  const response = await fetch(rpc!, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw Error(data.error?.message ?? "Local operator RPC failed");
  return data.result as T;
}

export async function connectOperator(page: Page, address: Address) {
  const addresses = await operatorRpc<Address[]>("eth_accounts");
  expect(addresses.map((value) => value.toLowerCase())).toContain(address.toLowerCase());
  await page.exposeFunction("operatorWalletSend", (params: unknown[]) =>
    operatorRpc("eth_sendTransaction", params),
  );
  await page.addInitScript((account) => {
    let connected = false;
    let chain = "0x128";
    const send = (window as unknown as {
      operatorWalletSend: (params: unknown[]) => Promise<unknown>;
    }).operatorWalletSend;
    Object.defineProperty(window, "ethereum", {
      value: {
        async request({ method, params }: { method: string; params?: unknown[] }) {
          switch (method) {
            case "eth_accounts": return connected ? [account] : [];
            case "eth_requestAccounts": connected = true; return [account];
            case "eth_chainId": return chain;
            case "wallet_switchEthereumChain": {
              const target = (params?.[0] as { chainId?: string })?.chainId;
              if (target !== "0x128") throw Error("Wrong operator wallet chain.");
              chain = target;
              return null;
            }
            case "eth_sendTransaction": {
              const call = params?.[0] as { from?: string };
              if (!connected || chain !== "0x128" || call.from?.toLowerCase() !== account.toLowerCase())
                throw Error("Wrong operator wallet account or chain.");
              return send(params!);
            }
            default: throw Error("Unexpected wallet method " + method);
          }
        },
      },
    });
  }, address);
}
