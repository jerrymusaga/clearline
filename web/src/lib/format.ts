import { formatUnits, parseUnits } from "viem";

export const USDC_DECIMALS = 6;

/** "10.00", "9.995", "0.49975": at least two decimals, never a trailing run of zeros beyond them. */
export function formatUsdc(value: bigint): string {
  const [whole, fraction = ""] = formatUnits(value, USDC_DECIMALS).split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return `${Number(whole).toLocaleString("en-US")}.${trimmed.padEnd(2, "0")}`;
}

/** Parses what a person types. Returns undefined for anything that is not a positive USDC amount. */
export function parseUsdc(text: string): bigint | undefined {
  const clean = text.trim().replace(/,/g, "");
  if (!/^\d*\.?\d{0,6}$/.test(clean) || clean === "" || clean === ".") return undefined;
  const value = parseUnits(clean, USDC_DECIMALS);
  return value > 0n ? value : undefined;
}

/** Pool-scale amounts, rounded to cents: "3.50". Use formatUsdc where the exact amount matters. */
export function formatUsdcCents(value: bigint): string {
  return (Number(value) / 10 ** USDC_DECIMALS).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const shortHash = (hash: string): string => `${hash.slice(0, 6)}…${hash.slice(-4)}`;

/** Fee in basis points as a percentage: 5 -> "0.05%". */
export const bpsPercent = (bps: number): string => `${(bps / 100).toFixed(2)}%`;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
