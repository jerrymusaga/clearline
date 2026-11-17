import data from "@/data/recorded.json";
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
export type Flow = { id: string; title: string; orderId?: string; amount?: number; steps: FlowStep[] };

export const timed = data.timed as TimedTransfer[];
export const flows = data.flows as Flow[];
export const stats = data.stats as { count: number; fastest: number; median: number; slowest: number; date: string };
export const requotes = data.requotes as { count: number; minBps: number; maxBps: number };

/** Across's solver repayment, measured on Ethereum mainnet (harness/src/across.ts). */
export const across = data.across as {
  hubPool: string;
  livenessSeconds: number;
  proposals: number;
  hours: number;
  intervalSeconds: number;
  repaidAfterSeconds: { earliest: number; latest: number };
} | null;

export const flow = (id: string): Flow | undefined => flows.find((f) => f.id === id);

/** The step of a flow whose label starts with `prefix`. */
export const step = (f: Flow | undefined, prefix: string): FlowStep | undefined =>
  f?.steps.find((s) => s.label.startsWith(prefix));
