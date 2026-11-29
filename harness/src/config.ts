import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineChain, type Address, type Hex, type Chain } from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";

export const ROOT = resolve(import.meta.dirname, "..", "..");

export const lasna = defineChain({
  id: 5_318_007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: ["https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
});

/** Lasna rejects a zero tip ("gas tip cap 0, minimum needed 1"), yet its RPC suggests 0. Pass this on every Lasna transaction. */
export const LASNA_TIP = { maxPriorityFeePerGas: 1n } as const;

export type Leg = {
  key: "base" | "uni";
  chain: Chain;
  rpc: string;
  spoke: Address;
  token: Address;
  callbackProxy: Address;
  /** ERC-7683 resolver for orders arriving on this chain; absent on deployments made before it existed. */
  resolver?: Address;
  explorer: string;
};

export type Network = {
  name: "local" | "testnet";
  lasnaRpc: string;
  lasnaExplorer: string;
  hub: Address;
  base: Leg;
  uni: Leg;
  /** Keys: [0] = user, [1] = LP. Testnet uses PRIVATE_KEY for both. */
  keys: Hex[];
  mintable: boolean;
};

/** Anvil's default dev keys (public, never use with real funds). */
export const ANVIL_KEYS: Hex[] = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9ad75c6c5a8f8",
  "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6",
];

export const LOCAL_RPC = { lasna: "http://127.0.0.1:8545", base: "http://127.0.0.1:8546", uni: "http://127.0.0.1:8547" };

function loadEnv(): Record<string, string> {
  const path = resolve(ROOT, ".env");
  const out: Record<string, string> = { ...process.env } as Record<string, string>;
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) out[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return out;
}

function readResolver(file: string): Address | undefined {
  const path = resolve(ROOT, "deployments", file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")).resolver as Address) : undefined;
}

function readJson(file: string): any {
  const path = resolve(ROOT, "deployments", file);
  if (!existsSync(path)) throw new Error(`missing deployments/${file}: deploy first`);
  return JSON.parse(readFileSync(path, "utf8"));
}

export function loadNetwork(name: string = arg("network", "local")): Network {
  if (name === "local") {
    const hub = readJson("local-lasna.json").hub as Address;
    const b = readJson("local-84532.json");
    const u = readJson("local-1301.json");
    return {
      name: "local",
      lasnaRpc: LOCAL_RPC.lasna,
      lasnaExplorer: "",
      hub,
      base: { key: "base", chain: baseSepolia, rpc: LOCAL_RPC.base, spoke: b.spoke, token: b.token, callbackProxy: b.callbackProxy, resolver: readResolver("local-resolver-84532.json"), explorer: "" },
      uni: { key: "uni", chain: unichainSepolia, rpc: LOCAL_RPC.uni, spoke: u.spoke, token: u.token, callbackProxy: u.callbackProxy, resolver: readResolver("local-resolver-1301.json"), explorer: "" },
      keys: ANVIL_KEYS.slice(0, 2),
      mintable: true,
    };
  }
  const env = loadEnv();
  if (!env.PRIVATE_KEY) throw new Error("PRIVATE_KEY missing in .env");
  const hub = readJson("lasna.json").hub as Address;
  const b = readJson("84532.json");
  const u = readJson("1301.json");
  return {
    name: "testnet",
    lasnaRpc: env.LASNA_RPC ?? "https://lasna-rpc.rnk.dev/",
    lasnaExplorer: "https://lasna.reactscan.net",
    hub,
    base: {
      key: "base", chain: baseSepolia, rpc: env.BASE_SEPOLIA_RPC ?? "https://sepolia.base.org",
      spoke: b.spoke, token: b.token, callbackProxy: b.callbackProxy, resolver: readResolver("resolver-84532.json"),
      explorer: "https://sepolia.basescan.org",
    },
    uni: {
      key: "uni", chain: unichainSepolia, rpc: env.UNICHAIN_SEPOLIA_RPC ?? "https://sepolia.unichain.org",
      spoke: u.spoke, token: u.token, callbackProxy: u.callbackProxy, resolver: readResolver("resolver-1301.json"),
      explorer: "https://sepolia.uniscan.xyz",
    },
    keys: [env.PRIVATE_KEY as Hex, (env.LP_PRIVATE_KEY ?? env.PRIVATE_KEY) as Hex],
    mintable: false,
  };
}

/** Minimal --flag value parser. */
export function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * USDC amounts for a run. "2" is 2 USDC every time; "0.5-20" draws each one between the two, weighted
 * toward small amounts (log-uniform, as real payments are), in whole cents. Every amount is recorded
 * with its run, so a varied batch is as checkable as a fixed one.
 */
export function amountPicker(spec: string): { next: () => bigint; max: bigint; label: string } {
  const cents = (usdc: number) => BigInt(Math.round(usdc * 100)) * 10_000n;
  const [lo, hi] = spec.split("-").map(Number);
  if (!(lo > 0) || (hi !== undefined && !(hi >= lo))) throw new Error(`--amount ${spec}: give a number, or a range like 0.5-20`);
  if (hi === undefined) return { next: () => cents(lo), max: cents(lo), label: `${lo} USDC` };
  return { next: () => cents(Math.exp(Math.log(lo) + Math.random() * (Math.log(hi) - Math.log(lo)))), max: cents(hi), label: `${lo} to ${hi} USDC, varied` };
}
