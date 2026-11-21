import { useEffect, useState } from "react";
import { parseAbiItem, type Address, type Hex } from "viem";
import { clients, lasnaClient } from "./clients";
import { HUB, LEGS, type LegKey } from "./config";
import { answered } from "./live";

// What liquidity providers did lately, read live from the hub's events on Reactive Lasna. Each
// deposit and withdrawal is rebuilt from the hub's reactions: a reaction's call data carries the
// vault event it answered, so the deposit, its confirmation, the request and the payout on Base or
// Unichain come from Lasna alone. Seconds are two blocks' timestamps on the same chain.

const EVENTS = [
  parseAbiItem("event DepositSeen(address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount)"),
  parseAbiItem("event SharesMinted(address indexed lp, uint256 indexed chainId, uint256 amount, uint256 shares)"),
  parseAbiItem("event DepositDropped(address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount)"),
  parseAbiItem("event WithdrawalWaiting(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares)"),
  parseAbiItem(
    "event WithdrawalApproved(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares, uint256 amount, uint256 fee)",
  ),
  parseAbiItem("event WithdrawalCancelled(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares)"),
  parseAbiItem("event WithdrawalClosed(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, bool paid)"),
] as const;

const RANGE = 20_000n;
const LOOKBACK = 200_000n; // about 58 hours of Lasna blocks

export type LpState = "confirming" | "shares" | "dropped" | "waiting" | "paying" | "paid" | "unpaid" | "cancelled";

export type LpAction = {
  key: string;
  kind: "deposit" | "withdrawal";
  chain: LegKey;
  lp: Address;
  /** USDC: the deposit, or the withdrawal's payout once approved. Shares while it waits. */
  amount?: number;
  shares?: number;
  fee?: number;
  state: LpState;
  waited: boolean;
  /** Seconds on the chain's own clock: deposit to confirmation, or request to payout. */
  seconds?: number;
  /** Timestamp of the deposit or request on its chain, for "how long ago". */
  startTs?: number;
  startTx?: Hex;
  endTx?: Hex;
  /** Lasna block of the latest hub event about it, for ordering. */
  block: bigint;
};

type Raw = {
  key: string;
  kind: LpAction["kind"];
  chain: LegKey;
  lp: Address;
  amount?: bigint;
  shares?: bigint;
  fee?: bigint;
  state: LpState;
  waited: boolean;
  firstReaction?: Hex; // answered the deposit or the request
  lastReaction?: Hex; // answered the confirmation or the payout
  block: bigint;
};

const legOf = (chainId: bigint): LegKey | undefined => Object.values(LEGS).find((l) => BigInt(l.chain.id) === chainId)?.key;

/** Finished actions do not change: kept for the next read. */
const done = new Map<string, LpAction>();
const FINAL: LpState[] = ["shares", "dropped", "paid", "unpaid", "cancelled"];

async function blockTs(chain: LegKey, block: bigint): Promise<number> {
  return Number((await clients[chain].getBlock({ blockNumber: block })).timestamp);
}

async function timings(r: Raw): Promise<Pick<LpAction, "seconds" | "startTs" | "startTx" | "endTx">> {
  const [start, end] = await Promise.all([
    r.firstReaction ? answered(r.firstReaction).catch(() => null) : null,
    r.lastReaction ? answered(r.lastReaction).catch(() => null) : null,
  ]);
  const [a, b] = await Promise.all([
    start ? blockTs(r.chain, start.block).catch(() => undefined) : undefined,
    end ? blockTs(r.chain, end.block).catch(() => undefined) : undefined,
  ]);
  return {
    startTs: a,
    startTx: start?.tx as Hex | undefined,
    endTx: end?.tx as Hex | undefined,
    seconds: a !== undefined && b !== undefined ? b - a : undefined,
  };
}

const usdc = (v?: bigint) => (v === undefined ? undefined : Number(v) / 1e6);

/** The latest deposits and withdrawals, newest first. */
export async function readLpActivity(limit = 8): Promise<LpAction[]> {
  const head = await lasnaClient.getBlockNumber();
  const oldest = head > LOOKBACK ? head - LOOKBACK : 0n;
  const logs: Awaited<ReturnType<typeof lasnaClient.getLogs<undefined, typeof EVENTS>>> = [];
  for (let to = head; to >= oldest && to > 0n; to -= RANGE) {
    const from = to - RANGE + 1n > oldest ? to - RANGE + 1n : oldest;
    const batch = await lasnaClient.getLogs({ address: HUB, events: EVENTS, fromBlock: from, toBlock: to });
    logs.unshift(...batch);
    const starts = logs.filter((l) => l.eventName === "DepositSeen" || l.eventName === "WithdrawalWaiting" || l.eventName === "WithdrawalApproved");
    if (starts.length >= limit * 2) break;
  }
  logs.sort((a, b) => (a.blockNumber === b.blockNumber ? (a.logIndex ?? 0) - (b.logIndex ?? 0) : a.blockNumber! < b.blockNumber! ? -1 : 1));

  const raws = new Map<string, Raw>();
  for (const l of logs) {
    const args = l.args as { lp: Address; chainId: bigint; depositId?: bigint; requestId?: bigint; amount?: bigint; shares?: bigint; fee?: bigint; paid?: boolean };
    const chain = legOf(args.chainId);
    if (!chain) continue;
    const block = l.blockNumber!;
    const tx = l.transactionHash!;
    switch (l.eventName) {
      case "DepositSeen": {
        const key = `d:${chain}:${args.depositId}`;
        raws.set(key, { key, kind: "deposit", chain, lp: args.lp, amount: args.amount, state: "confirming", waited: false, firstReaction: tx, block });
        break;
      }
      case "SharesMinted": {
        // No deposit id on this event: it belongs to the oldest deposit of this LP on this chain still confirming.
        const open = [...raws.values()].find((r) => r.kind === "deposit" && r.state === "confirming" && r.chain === chain && r.lp.toLowerCase() === args.lp.toLowerCase());
        if (open) Object.assign(open, { state: "shares", amount: args.amount, shares: args.shares, lastReaction: tx, block });
        break;
      }
      case "DepositDropped": {
        const r = raws.get(`d:${chain}:${args.depositId}`);
        if (r) Object.assign(r, { state: "dropped", block });
        break;
      }
      case "WithdrawalWaiting": {
        const key = `w:${chain}:${args.requestId}`;
        raws.set(key, { key, kind: "withdrawal", chain, lp: args.lp, shares: args.shares, state: "waiting", waited: true, firstReaction: tx, block });
        break;
      }
      case "WithdrawalApproved": {
        const key = `w:${chain}:${args.requestId}`;
        const r = raws.get(key);
        if (r) Object.assign(r, { state: "paying", amount: args.amount, fee: args.fee, block });
        else raws.set(key, { key, kind: "withdrawal", chain, lp: args.lp, shares: args.shares, amount: args.amount, fee: args.fee, state: "paying", waited: false, firstReaction: tx, block });
        break;
      }
      case "WithdrawalCancelled": {
        const r = raws.get(`w:${chain}:${args.requestId}`);
        if (r) Object.assign(r, { state: "cancelled", block });
        break;
      }
      case "WithdrawalClosed": {
        const r = raws.get(`w:${chain}:${args.requestId}`);
        if (r) Object.assign(r, { state: args.paid ? "paid" : "unpaid", lastReaction: args.paid ? tx : undefined, block });
        break;
      }
    }
  }

  const latest = [...raws.values()].sort((a, b) => (a.block === b.block ? 0 : a.block > b.block ? -1 : 1)).slice(0, limit);
  return Promise.all(
    latest.map(async (r) => {
      const cached = done.get(r.key);
      if (cached) return cached;
      const action: LpAction = {
        key: r.key,
        kind: r.kind,
        chain: r.chain,
        lp: r.lp,
        amount: usdc(r.amount),
        shares: usdc(r.shares),
        fee: usdc(r.fee),
        state: r.state,
        waited: r.waited,
        block: r.block,
        ...(await timings(r)),
      };
      if (FINAL.includes(action.state) && action.startTs !== undefined && (action.seconds !== undefined || !r.lastReaction)) done.set(r.key, action);
      return action;
    }),
  );
}

const LINES = [
  parseAbiItem("function waitingCount(uint256 chainId) view returns (uint256)"),
  parseAbiItem("function totalPendingDeposits() view returns (uint256)"),
] as const;

/** Per chain, how many withdrawals wait in line; and deposits the hub has seen but not yet confirmed. */
export async function readLines(): Promise<{ waiting: Record<LegKey, number>; pending: bigint }> {
  const count = (chain: LegKey) =>
    lasnaClient.readContract({ address: HUB, abi: LINES, functionName: "waitingCount", args: [BigInt(LEGS[chain].chain.id)] });
  const [base, uni, pending] = await Promise.all([
    count("base"),
    count("uni"),
    lasnaClient.readContract({ address: HUB, abi: LINES, functionName: "totalPendingDeposits" }),
  ]);
  return { waiting: { base: Number(base), uni: Number(uni) }, pending };
}

export type LpLive = { actions: LpAction[]; waiting: Record<LegKey, number>; pending: bigint };

/** The pool's LP activity and its lines, refreshed every `ms`; undefined until the first read returns. */
export function useLpActivity(limit = 8, ms = 12_000, bump = 0): LpLive | undefined {
  const [live, setLive] = useState<LpLive>();
  useEffect(() => {
    let on = true;
    const read = () =>
      Promise.all([readLpActivity(limit), readLines()])
        .then(([actions, lines]) => on && setLive({ actions, ...lines }))
        .catch(() => undefined);
    void read();
    const timer = setInterval(read, ms);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [limit, ms, bump]);
  return live;
}
