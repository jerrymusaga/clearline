"use client";

import { useEffect, useSyncExternalStore } from "react";
import { createWalletClient, custom, http, type Address, type Hex, type WalletClient } from "viem";
import { LOCAL, type Leg } from "./config";

// A small wallet connection for browser-extension wallets, on viem alone. Wallets are found
// through EIP-6963 (each announces itself), with window.ethereum as the fallback for older ones.
// Nothing here runs until the visitor chooses to send: watching needs no wallet.

type Provider = {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on?(event: string, handler: (...args: never[]) => void): void;
};

export type WalletOption = { id: string; name: string; icon?: string; provider: Provider };

export type WalletState = {
  status: "disconnected" | "connecting" | "connected";
  address?: Address;
  chainId?: number;
  walletName?: string;
  options: WalletOption[];
  error?: string;
};

/** Local devnet only: sign with a well-known anvil key instead of a wallet, so flows can be tested headlessly. */
const DEV_KEY = LOCAL ? (process.env.NEXT_PUBLIC_DEV_KEY as Hex | undefined) : undefined;
const REMEMBER = "clearline:wallet";

const SERVER: WalletState = { status: "disconnected", options: [] };
let state: WalletState = SERVER;
let active: Provider | undefined;
let started = false;
const listeners = new Set<() => void>();

function set(patch: Partial<WalletState>) {
  state = { ...state, ...patch };
  listeners.forEach((notify) => notify());
}

function addOption(option: WalletOption) {
  if (state.options.some((o) => o.id === option.id)) return;
  set({ options: [...state.options, option] });
}

async function attach(option: WalletOption, accounts: string[]) {
  active = option.provider;
  const chainHex = (await active.request({ method: "eth_chainId" })) as string;
  set({ status: "connected", address: accounts[0] as Address, chainId: Number.parseInt(chainHex, 16), walletName: option.name, error: undefined });
  try {
    localStorage.setItem(REMEMBER, option.id);
  } catch {
    // Private windows may refuse storage; the connection still works for this visit.
  }
  active.on?.("accountsChanged", ((next: string[]) => {
    if (next.length === 0) disconnect();
    else set({ address: next[0] as Address });
  }) as never);
  active.on?.("chainChanged", ((hex: string) => set({ chainId: Number.parseInt(hex, 16) })) as never);
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;

  if (DEV_KEY) {
    void devConnect();
    return;
  }

  window.addEventListener("eip6963:announceProvider", ((event: CustomEvent) => {
    const { info, provider } = event.detail as { info: { rdns: string; name: string; icon?: string }; provider: Provider };
    addOption({ id: info.rdns, name: info.name, icon: info.icon, provider });
  }) as EventListener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));

  // Give wallets a moment to announce, then fall back to window.ethereum and restore the last connection.
  window.setTimeout(async () => {
    const injected = (window as unknown as { ethereum?: Provider }).ethereum;
    if (state.options.length === 0 && injected) addOption({ id: "injected", name: "Browser wallet", provider: injected });
    let remembered: string | null = null;
    try {
      remembered = localStorage.getItem(REMEMBER);
    } catch {
      remembered = null;
    }
    const option = state.options.find((o) => o.id === remembered);
    if (!option) return;
    try {
      const accounts = (await option.provider.request({ method: "eth_accounts" })) as string[];
      if (accounts.length > 0) await attach(option, accounts);
    } catch {
      // A wallet that will not answer silently is simply not reconnected.
    }
  }, 200);
}

async function devConnect() {
  const { privateKeyToAccount } = await import("viem/accounts");
  set({ status: "connected", address: privateKeyToAccount(DEV_KEY as Hex).address, walletName: "Local dev key" });
}

/** Ask a wallet for an account. With several wallets installed, pass the one the visitor picked. */
export async function connect(optionId?: string): Promise<boolean> {
  start();
  if (DEV_KEY && state.status !== "connected") await devConnect();
  if (state.status === "connected") return true;
  const option = state.options.find((o) => o.id === optionId) ?? state.options[0];
  if (!option) {
    set({ error: "No wallet found in this browser. Install a browser wallet such as MetaMask or Rabby, then reload." });
    return false;
  }
  set({ status: "connecting", error: undefined });
  try {
    const accounts = (await option.provider.request({ method: "eth_requestAccounts" })) as string[];
    if (accounts.length === 0) throw new Error("The wallet returned no account.");
    await attach(option, accounts);
    return true;
  } catch (error) {
    set({ status: "disconnected", error: rejected(error) ? "You closed the wallet request." : message(error) });
    return false;
  }
}

export function disconnect() {
  active = undefined;
  try {
    localStorage.removeItem(REMEMBER);
  } catch {
    // nothing to forget
  }
  set({ status: "disconnected", address: undefined, chainId: undefined, walletName: undefined });
}

/** Have the wallet switch to `leg`, adding the chain first if the wallet does not know it. */
export async function switchTo(leg: Leg): Promise<void> {
  if (DEV_KEY || !active || state.chainId === leg.chain.id) return;
  const chainId = `0x${leg.chain.id.toString(16)}`;
  try {
    await active.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    const code = (error as { code?: number })?.code;
    // 4902: the wallet does not know the chain. 4100: newer MetaMask refuses a chain this site was
    // not granted; adding it asks the visitor, grants it and switches.
    if (code !== 4902 && code !== 4100 && !/unrecognized|not been added|unknown chain|not been authorized/i.test(message(error))) throw error;
    await active.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId, chainName: leg.name, nativeCurrency: leg.chain.nativeCurrency, rpcUrls: leg.rpc, blockExplorerUrls: [leg.explorer] }],
    });
    await active.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  }
  set({ chainId: leg.chain.id });
}

/** A viem wallet client for `leg`, signing with the connected account. */
export async function walletClient(leg: Leg): Promise<WalletClient> {
  if (DEV_KEY) {
    const { privateKeyToAccount } = await import("viem/accounts");
    return createWalletClient({ account: privateKeyToAccount(DEV_KEY), chain: leg.chain, transport: http(leg.rpc[0]) });
  }
  if (!active || !state.address) throw new Error("Connect a wallet first.");
  return createWalletClient({ account: state.address, chain: leg.chain, transport: custom(active) });
}

export function useWallet(): WalletState {
  useEffect(start, []);
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state,
    () => SERVER,
  );
}

/** True when the person dismissed the wallet's prompt (EIP-1193 code 4001). */
export function rejected(error: unknown): boolean {
  const e = error as { code?: number; cause?: { code?: number } };
  return e?.code === 4001 || e?.cause?.code === 4001 || /user rejected|user denied|rejected the request/i.test(message(error));
}

function message(error: unknown): string {
  const e = error as { shortMessage?: string; message?: string };
  return e?.shortMessage ?? e?.message ?? String(error);
}
