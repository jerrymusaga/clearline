import data from "@/data/recorded.json";
import measuredData from "@/data/measured.json";
import type { Direction, LegKey } from "./config";

// Typed access to the evidence in src/data/recorded.json (written by `npm run data` from the
// harness's results). Everything here is a real testnet transaction.

export type TimedTransfer = {
  orderId: string;
  direction: Direction;
  amount: number;
  /** Origin block to destination block, by block timestamps (whole seconds). */
  seconds: number;
  openTx: string;
  hubTx?: string;
  payTx: string;
  openTs: number;
  /** Origin receipt to payout seen, from the machine that ran the test (ms). */
  seenMs: number;
};

export type FlowStep = { chain: LegKey | "lasna"; label: string; tx: string; t: number };
export type Flow = {
  id: string;
  title: string;
  orderId?: string;
  amount?: number;
  /** One interval inside the flow, block timestamps apart (lpwait: settlement to the LP's payout). */
  measured?: { label: string; seconds: number };
  steps: FlowStep[];
};

export const timed = data.timed as TimedTransfer[];
export const flows = data.flows as Flow[];
export const stats = data.stats as unknown as { count: number; fastest: number; median: number; slowest: number; date: string };
export const requotes = data.requotes as unknown as { count: number; minBps: number; maxBps: number };

/** Across's solver repayment, measured on Ethereum mainnet (harness/src/across.ts). */
export const across = data.across as {
  hubPool: string;
  livenessSeconds: number;
  proposals: number;
  hours: number;
  intervalSeconds: number;
  repaidAfterSeconds: { earliest: number; latest: number };
} | null;

/** One recorded rescue: the event that put the loan under its line, the guard's reaction and
 *  Clearline's release (one Lasna transaction), and the payout that repaid the loan. */
export type RecordedRescue = {
  seconds: number;
  /** Seconds counted in Base blocks (200 ms each) from the event to the repayment; null when not recorded. */
  blockSeconds: number | null;
  repaid: number;
  trigger: { tx: string; what: string };
  release: string;
  payout: string;
  settled: string | null;
  /** Health before the event, after it, and once repaid; null when not recorded. */
  health: { before: number; after: number; restored: number } | null;
};

export type RescueData = {
  guard: `0x${string}`;
  receiver: `0x${string}`;
  morpho: `0x${string}`;
  marketId: `0x${string}`;
  market: { loanToken: `0x${string}`; collateralToken: `0x${string}`; oracle: `0x${string}`; irm: `0x${string}`; lltv: string };
  feed: `0x${string}`;
  aggregator: `0x${string}`;
  demo: { borrower: `0x${string}`; standingId: `0x${string}`; reserve: number; triggerBps: number; targetBps: number } | null;
  rescues: RecordedRescue[];
  /** Live rescues in a row, timed in Base blocks (200 ms each); null before the benchmark ran. */
  benchmark: { count: number; median: number; fastest: number; slowest: number } | null;
};

/** Rescue's contracts, our demo plan and every recorded rescue; null before Rescue is deployed. */
export const rescue = ((data as { rescue?: unknown }).rescue ?? null) as RescueData | null;

/** One live EventTrigger run: a market result or a Chainlink price update deciding a standing order. */
export type TriggerRun = {
  mode: "market" | "price";
  outcome: "yes" | "no" | null;
  line: string | null;
  /** For a price: whether it paid when the price went above or below the line. */
  direction: "above" | "below" | null;
  observed: string | null;
  amount: number;
  opened: `0x${string}`;
  event: `0x${string}`;
  decided: `0x${string}`;
  outcomeTx: `0x${string}`;
  outcomeChain: "base" | "uni";
  /** Base blocks (200 ms each) from the event to the payout, when both are on Base. */
  baseBlocks: number | null;
  seconds: number | null;
};

/** A transaction and the chain it is on. */
export type ChainTx = { chain: LegKey | "lasna" | "sepolia"; tx: `0x${string}` };

/** One step of a chain reaction: an escrow released by its rule and paid on the other chain. */
export type ReachLeg = { opened: ChainTx; release: ChainTx; paid: ChainTx; seconds: number };

/** Runs that stretch the rail past two chains and one payment. */
export type Reach = {
  /** A market resolves on Ethereum Sepolia; an escrow on Unichain pays on Base. */
  three: { amount: number; opened: ChainTx; event: ChainTx; decided: ChainTx; paid: ChainTx; seconds: number } | null;
  /** The same, and that payment arriving releases a second escrow, on Base, paid on Unichain. */
  chain: { amount: number; event: ChainTx; first: ReachLeg; second: ReachLeg; seconds: number } | null;
};

export type ConditionsData = {
  eventTrigger: `0x${string}`;
  scheduledPayout: `0x${string}`;
  market: `0x${string}` | null;
  triggerRuns: TriggerRun[];
  /** The latest timed Uniswap run: paid on Base as ETH, `baseBlocks` (200 ms each) after the trade. */
  uniswapRun?: { amount: number; line: string; ethOut: string; trade: `0x${string}`; decided: `0x${string}`; paid: `0x${string}`; baseBlocks: number } | null;
  reach?: Reach;
  /** Our Uniswap v4 pool (native ETH / USDC) on Base Sepolia, and SwapOnArrival. */
  uniswap?: {
    poolManager: `0x${string}`;
    swapOnArrival: `0x${string}`;
    poolKey: { currency0: `0x${string}`; currency1: `0x${string}`; fee: number; tickSpacing: number; hooks: `0x${string}` };
    poolId: `0x${string}`;
  } | null;
};

/** Conditions anyone can name, and EventTrigger's recorded runs; null before they are deployed. */
export const conditions = ((data as { conditions?: unknown }).conditions ?? null) as ConditionsData | null;

export const flow = (id: string): Flow | undefined => flows.find((f) => f.id === id);

/** The step of a flow whose label starts with `prefix`. */
export const step = (f: Flow | undefined, prefix: string): FlowStep | undefined =>
  f?.steps.find((s) => s.label.startsWith(prefix));

// Every kind of event, timed block to block: written by the harness (`npm run judges`), the same rows as
// the README's latency table.
export type MeasuredRow = { key: string; when: string; paid: string; runs: number; median: string; fastest: string; slowest: string; within1: number; clock: string };
export const measured = measuredData as { rows: MeasuredRow[]; held: { cap: number; hold: number; after: number; runs: number; fastest: number; slowest: number } | null; reliability: { callbacks: number; orders: number; resent: number; ended: number } | null };
