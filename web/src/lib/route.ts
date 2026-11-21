"use client";

import { useSyncExternalStore } from "react";
import { formatEther, parseEther } from "viem";
import { hubAbi, spokeAbi, systemAbi } from "./abi";
import { clients, lasnaClient } from "./clients";
import { HUB, LEGS, SYSTEM, other, type Direction, type LegKey } from "./config";

// The state of the route, read from the three chains without a wallet: what a transfer costs
// right now, whether it would be instant, and whether the hub can react at all.

/** What one transfer costs the hub in reactions on Lasna (measured: about 0.1 lREACT), with a margin. */
const COST_PER_TRANSFER = parseEther("0.12");
const LOW_AFTER = 5n; // "low" once fewer transfers than this are funded

export type DirectionState = {
  direction: Direction;
  from: LegKey;
  to: LegKey;
  /** Fee for this direction right now, in basis points. The hub moves it with the pool's inventory. */
  feeBps: number;
  /** How much the pool will pay into `to` instantly. Larger transfers are held for `finalityDelay`. */
  instantBudget: bigint;
  /** True after an origin reorg was detected: every transfer from `from` is held. */
  halted: boolean;
  /** Liquidity on `to` not promised to anyone else. A larger payout queues. */
  freeLiquidity: bigint;
  paused: boolean;
  minAmount: bigint;
};

export type RouteState = {
  /** When this was read (ms). */
  at: number;
  finalityDelay: number;
  hubBalance: bigint;
  hubDebt: bigint;
  /** open: transfers go through. low: they do, but the hub's funds are nearly spent. closed: do not send. */
  status: "open" | "low" | "closed";
  /** One plain sentence for the status. */
  reason: string;
  transfersFunded: number;
  directions: Record<Direction, DirectionState>;
  pool: { base: bigint; uni: bigint; totalAssets: bigint; totalShares: bigint };
};

async function readLeg(from: LegKey) {
  const leg = LEGS[from];
  const client = clients[from];
  const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: leg.spoke, abi: spokeAbi, functionName, args } as never) as Promise<T>;
  const [feeBps, paused, minAmount, liquidity] = await Promise.all([
    read<number>("feeFor", [BigInt(LEGS[other(from)].chain.id)]),
    read<boolean>("paused"),
    read<bigint>("minAmount"),
    read<bigint>("liquidity"),
  ]);
  return { feeBps, paused, minAmount, liquidity };
}

async function readHub() {
  const hub = <T,>(functionName: string, args: readonly unknown[] = []) =>
    lasnaClient.readContract({ address: HUB, abi: hubAbi, functionName, args } as never) as Promise<T>;
  const id = (key: LegKey) => BigInt(LEGS[key].chain.id);
  const [finalityDelay, budgetBase, budgetUni, haltedBase, haltedUni, freeBase, freeUni, totalAssets, totalShares, balance, debt, reserves] =
    await Promise.all([
      hub<bigint>("finalityDelay"),
      hub<bigint>("budgetLevel", [id("base")]),
      hub<bigint>("budgetLevel", [id("uni")]),
      hub<boolean>("instantHalted", [id("base")]),
      hub<boolean>("instantHalted", [id("uni")]),
      hub<bigint>("available", [id("base")]),
      hub<bigint>("available", [id("uni")]),
      hub<bigint>("totalAssets"),
      hub<bigint>("totalShares"),
      lasnaClient.getBalance({ address: HUB }),
      lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "debt", args: [HUB] }).catch(() => 0n),
      // Prepaid on Reactive's system contract, which charges these before the hub's own balance.
      lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "reserves", args: [HUB] }).catch(() => 0n),
    ]);
  return {
    finalityDelay: Number(finalityDelay),
    budget: { base: budgetBase, uni: budgetUni },
    halted: { base: haltedBase, uni: haltedUni },
    free: { base: freeBase, uni: freeUni },
    totalAssets,
    totalShares,
    balance,
    debt,
    reserves,
  };
}

export async function readRouteState(): Promise<RouteState> {
  const [hub, base, uni] = await Promise.all([readHub(), readLeg("base"), readLeg("uni")]);
  const legs = { base, uni };

  const directionState = (from: LegKey): DirectionState => {
    const to = other(from);
    return {
      direction: from === "base" ? "base->uni" : "uni->base",
      from,
      to,
      feeBps: legs[from].feeBps,
      instantBudget: hub.budget[to],
      halted: hub.halted[from],
      freeLiquidity: hub.free[to],
      paused: legs[from].paused,
      minAmount: legs[from].minAmount,
    };
  };

  const funded = Number((hub.balance + hub.reserves) / COST_PER_TRANSFER);
  let status: RouteState["status"] = "open";
  let reason = "The contract that pays transfers out is funded and working.";
  if (hub.debt > 0n) {
    status = "closed";
    reason = `Transfers are paused: the contract that pays them out owes ${formatEther(hub.debt)} lREACT in network fees. They resume once it is topped up.`;
  } else if (funded < 1) {
    status = "closed";
    reason = "Transfers are paused: the contract that pays them out has run out of lREACT for network fees. They resume once it is topped up.";
  } else if (base.paused && uni.paused) {
    status = "closed";
    reason = "Transfers are paused by the operator.";
  } else if (BigInt(funded) < LOW_AFTER) {
    status = "low";
    reason = `Transfers work, but the contract that pays them out has network fees for about ${funded} more.`;
  }

  return {
    at: Date.now(),
    finalityDelay: hub.finalityDelay,
    hubBalance: hub.balance,
    hubDebt: hub.debt,
    status,
    reason,
    transfersFunded: funded,
    directions: { "base->uni": directionState("base"), "uni->base": directionState("uni") },
    pool: { base: base.liquidity, uni: uni.liquidity, totalAssets: hub.totalAssets, totalShares: hub.totalShares },
  };
}

// ---------------------------------------------------------------------------- shared store

export type RouteSnapshot = { state?: RouteState; error?: string; loading: boolean };

const EMPTY: RouteSnapshot = { loading: true };
let snapshot: RouteSnapshot = EMPTY;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

/** Read the route again now, for example right after a transfer changed it. */
export async function refreshRoute(): Promise<void> {
  try {
    snapshot = { state: await readRouteState(), loading: false };
  } catch {
    // Keep the last good reading on screen; say that it could not be refreshed.
    snapshot = { state: snapshot.state, loading: false, error: "Could not reach the chains to read the route. Retrying." };
  }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    void refreshRoute();
    timer = setInterval(() => {
      if (!document.hidden) void refreshRoute();
    }, 8_000);
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0 && timer) clearInterval(timer);
  };
}

/** The route's state, refreshed every 8 s while something on screen uses it. */
export function useRoute(): RouteSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
}
