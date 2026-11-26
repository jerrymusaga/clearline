import { defineChain, type Address, type Chain } from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import recorded from "@/data/recorded.json";

/**
 * Where the app points. Testnet addresses come from the recorded data file, which is generated
 * from `deployments/`. `NEXT_PUBLIC_NETWORK=local` points at the harness's local devnet instead,
 * with addresses from `.env.local` (see web/README.md).
 */
export const LOCAL = process.env.NEXT_PUBLIC_NETWORK === "local";

export type LegKey = "base" | "uni";
export type Direction = "base->uni" | "uni->base";

export const lasna = defineChain({
  id: 5_318_007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: [LOCAL ? "http://127.0.0.1:8545" : "https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
});

export type Leg = {
  key: LegKey;
  /** Full name, as the chain calls itself. */
  name: string;
  chain: Chain;
  rpc: string[];
  explorer: string;
  spoke: Address;
  usdc: Address;
  resolver?: Address;
  /** Where to get test funds. */
  gasFaucet: string;
};

const env = (name: string): Address => {
  const value = {
    NEXT_PUBLIC_HUB: process.env.NEXT_PUBLIC_HUB,
    NEXT_PUBLIC_BASE_SPOKE: process.env.NEXT_PUBLIC_BASE_SPOKE,
    NEXT_PUBLIC_UNI_SPOKE: process.env.NEXT_PUBLIC_UNI_SPOKE,
    NEXT_PUBLIC_BASE_USDC: process.env.NEXT_PUBLIC_BASE_USDC,
    NEXT_PUBLIC_UNI_USDC: process.env.NEXT_PUBLIC_UNI_USDC,
  }[name];
  if (!value) throw new Error(`${name} is not set: run \`npm run data -- --network local\``);
  return value as Address;
};

const c = recorded.contracts;

export const HUB: Address = LOCAL ? env("NEXT_PUBLIC_HUB") : (c.hub as Address);
/** Where the hub's owner functions and reads run from (delegatecall); listed with the contracts. */
export const HUB_MODULE = (c as { hubModule?: Address }).hubModule;
/** Reactive's system contract on Lasna: it holds each reactive contract's debt. */
export const SYSTEM: Address = "0x8888888888888888888888888888888888888888";

export const LEGS: Record<LegKey, Leg> = {
  base: {
    key: "base",
    name: "Base Sepolia",
    chain: baseSepolia,
    rpc: LOCAL ? ["http://127.0.0.1:8546"] : ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"],
    explorer: "https://sepolia.basescan.org",
    spoke: LOCAL ? env("NEXT_PUBLIC_BASE_SPOKE") : (c.base.spoke as Address),
    usdc: LOCAL ? env("NEXT_PUBLIC_BASE_USDC") : (c.base.usdc as Address),
    resolver: LOCAL ? undefined : (c.base.resolver as Address | undefined),
    gasFaucet: "https://docs.base.org/base-chain/tools/network-faucets",
  },
  uni: {
    key: "uni",
    name: "Unichain Sepolia",
    chain: unichainSepolia,
    rpc: LOCAL ? ["http://127.0.0.1:8547"] : ["https://sepolia.unichain.org", "https://unichain-sepolia-rpc.publicnode.com"],
    explorer: "https://sepolia.uniscan.xyz",
    spoke: LOCAL ? env("NEXT_PUBLIC_UNI_SPOKE") : (c.uni.spoke as Address),
    usdc: LOCAL ? env("NEXT_PUBLIC_UNI_USDC") : (c.uni.usdc as Address),
    resolver: LOCAL ? undefined : (c.uni.resolver as Address | undefined),
    gasFaucet: "https://docs.unichain.org/docs/tools/faucets",
  },
};

export const USDC_FAUCET = "https://faucet.circle.com";

/**
 * Circle's published average time to attest a CCTP Fast Transfer from Base or from Unichain
 * (1 block confirmation). The mint on the destination is a further transaction after this.
 */
export const CIRCLE_ATTEST_SECONDS = 8;
export const CIRCLE_TIMES_URL = "https://developers.circle.com/cctp/required-block-confirmations";
export const REPO = "https://github.com/jerrymusaga/clearline";
/** Where the app is served in production; link previews are built from it. */
export const SITE = "https://clearline-transfer.vercel.app";

export const other = (key: LegKey): LegKey => (key === "base" ? "uni" : "base");
export const direction = (from: LegKey): Direction => (from === "base" ? "base->uni" : "uni->base");
export const originOf = (d: Direction): LegKey => (d === "base->uni" ? "base" : "uni");

export const legByChainId = (id: number): Leg | undefined => Object.values(LEGS).find((l) => l.chain.id === id);

/** Explorer links. A chain key, or "lasna" for the hub's reactions. */
export function txUrl(chain: LegKey | "lasna" | "sepolia", hash: string): string {
  const explorer = chain === "lasna" ? lasna.blockExplorers.default.url : chain === "sepolia" ? "https://sepolia.etherscan.io" : LEGS[chain].explorer;
  return `${explorer}/tx/${hash}`;
}
export function addressUrl(chain: LegKey | "lasna", address: string): string {
  const explorer = chain === "lasna" ? lasna.blockExplorers.default.url : LEGS[chain].explorer;
  return `${explorer}/address/${address}`;
}
