import { useEffect, useState } from "react";
import { parseAbiItem, type Hex } from "viem";
import { clients, lasnaClient } from "./clients";
import { HUB, LEGS, type LegKey } from "./config";
import type { TimedTransfer } from "./recorded";

// The latest transfers, read live from the chains. The hub on Reactive Lasna sees every order:
// OrderTracked when it reacts to an order opening, StageChanged to Settling when it reacts to the
// payout. Each of those reactions is a Lasna transaction whose call data carries the event it
// answered (Reactive's system contract calls react() with the log record), so the order's own
// transactions on Base and Unichain, and their blocks, come from Lasna alone. Seconds are the
// two blocks' timestamps apart, the same measure as the recorded runs.

const tracked = parseAbiItem(
  "event OrderTracked(bytes32 indexed orderId, uint256 indexed originChainId, uint256 indexed dstChainId, uint256 amountOut, bool instant)",
);
const staged = parseAbiItem("event StageChanged(bytes32 indexed orderId, uint8 stage, uint8 attempt)");

/** Hub stages that tell how an order was paid (ClearlineHub.Stage). */
const QUEUED = 3;
const SETTLING = 5;
/** Lasna blocks per log call, and how far back to look: about 58 hours. */
const RANGE = 20_000n;
const LOOKBACK = 200_000n;

export type LiveTransfer = TimedTransfer & {
  /** How it was paid: at once, held for finality, queued then paid, or filled by a solver. */
  how: "paid at once" | "held for finality" | "queued, then paid" | "filled by a solver";
};

export type Answered = { chainId: number; contract: string; block: bigint; tx: Hex; data: string[] };

/** The event a hub reaction answered, from the reaction's call data. Null for anything that is not
 *  the hub reacting to a vault event on Base or Unichain (a condition's release, a cron tick). */
export async function answered(tx: Hex): Promise<Answered | null> {
  const t = await lasnaClient.getTransaction({ hash: tx });
  const w: string[] = t.input.slice(10).match(/.{64}/g) ?? [];
  if (w.length < 13 || `0x${w[0]!.slice(24)}`.toLowerCase() !== HUB.toLowerCase()) return null;
  const word = (i: number) => BigInt(`0x${w[i]}`);
  const off = 2 + Number(word(8) / 32n);
  const n = off < w.length ? Number(word(off) / 32n) : 0;
  return { chainId: Number(word(2)), contract: `0x${w[3].slice(24)}`, block: word(9), tx: `0x${w[12]}`, data: w.slice(off + 1, off + 1 + n) };
}

const legOf = (chainId: number): LegKey | undefined => Object.values(LEGS).find((l) => l.chain.id === chainId)?.key;

/** Transfers already read do not change: they are kept for the next read. */
const known = new Map<string, LiveTransfer>();

/** The latest paid transfers, newest first. */
export async function readLatestTransfers(limit = 8): Promise<LiveTransfer[]> {
  const head = await lasnaClient.getBlockNumber();
  // Windows of the lookback, newest first; the client batches the calls into one request.
  const windows = (oldest: bigint) => {
    const list: [bigint, bigint][] = [];
    for (let to = head; to >= oldest && to > 0n; to -= RANGE) list.push([to - RANGE + 1n > oldest ? to - RANGE + 1n : oldest, to]);
    return list;
  };
  // Newest window first, stopping once there are enough: recent traffic is found in one call.
  const opened: { orderId: Hex; tx: Hex; block: bigint; instant: boolean }[] = [];
  for (const [fromBlock, toBlock] of windows(head > LOOKBACK ? head - LOOKBACK : 0n)) {
    const logs = await lasnaClient.getLogs({ address: HUB, event: tracked, fromBlock, toBlock });
    for (const l of logs) opened.push({ orderId: l.args.orderId!, tx: l.transactionHash!, block: l.blockNumber!, instant: l.args.instant! });
    if (opened.length >= limit * 2) break;
  }
  opened.sort((a, b) => (a.block === b.block ? 0 : a.block > b.block ? -1 : 1));
  const recent = opened.slice(0, limit * 2); // some are releases, or not paid yet
  if (!recent.length) return [];

  // Every stage each order went through since the oldest of them was opened.
  const stages = new Map<string, { stage: number; tx: Hex }[]>();
  const ids = recent.filter((r) => !known.has(r.orderId)).map((r) => r.orderId);
  if (ids.length) {
    const stageLogs = await Promise.all(
      windows(recent[recent.length - 1]!.block).map(([fromBlock, toBlock]) =>
        lasnaClient.getLogs({ address: HUB, event: staged, args: { orderId: ids }, fromBlock, toBlock }),
      ),
    );
    for (const l of stageLogs.flat()) {
      const list = stages.get(l.args.orderId!) ?? [];
      list.push({ stage: Number(l.args.stage), tx: l.transactionHash! });
      stages.set(l.args.orderId!, list);
    }
  }

  // The newest paid ones, each rebuilt from its two reactions, all at once.
  const paidOnes = recent.filter((r) => known.has(r.orderId) || stages.get(r.orderId)?.some((s) => s.stage === SETTLING)).slice(0, limit);
  const built = await Promise.all(paidOnes.map((r) => known.get(r.orderId) ?? rebuild(r, stages.get(r.orderId) ?? [])));
  return built.filter((t): t is LiveTransfer => t !== null);
}

async function rebuild(
  r: { orderId: Hex; tx: Hex; instant: boolean },
  history: { stage: number; tx: Hex }[],
): Promise<LiveTransfer | null> {
  const paid = history.find((s) => s.stage === SETTLING);
  if (!paid) return null;
  {
    try {
      const [open, pay] = await Promise.all([answered(r.tx), answered(paid.tx)]);
      if (!open || !pay) return null;
      const from = legOf(open.chainId);
      const to = legOf(pay.chainId);
      if (!from || !to || from === to || open.contract.toLowerCase() !== LEGS[from].spoke.toLowerCase()) return null;
      const [a, b] = await Promise.all([clients[from].getBlock({ blockNumber: open.block }), clients[to].getBlock({ blockNumber: pay.block })]);
      // OrderOpened carries the order (amount is its seventh word); Delivered carries the filler.
      const amount = open.data.length > 6 ? Number(BigInt(`0x${open.data[6]}`)) / 1e6 : 0;
      const filler = pay.data.length > 1 ? BigInt(`0x${pay.data[1]}`) : 0n;
      const how: LiveTransfer["how"] = filler !== 0n
        ? "filled by a solver"
        : !r.instant
          ? "held for finality"
          : history.some((s) => s.stage === QUEUED)
            ? "queued, then paid"
            : "paid at once";
      const t: LiveTransfer = {
        orderId: r.orderId,
        direction: from === "base" ? "base->uni" : "uni->base",
        amount,
        seconds: Number(b.timestamp - a.timestamp),
        openTx: open.tx,
        hubTx: r.tx,
        payTx: pay.tx,
        openTs: Number(a.timestamp),
        seenMs: 0,
        how,
      };
      known.set(r.orderId, t);
      return t;
    } catch {
      return null; // left out; the next read may find it
    }
  }
}

/** The latest paid transfers, refreshed every `ms`; undefined until the first read returns. */
export function useLatestTransfers(limit = 8, ms = 30_000): LiveTransfer[] | undefined {
  const [rows, setRows] = useState<LiveTransfer[]>();
  useEffect(() => {
    let live = true;
    const read = () =>
      readLatestTransfers(limit)
        .then((r) => live && setRows(r))
        .catch(() => undefined);
    void read();
    const timer = setInterval(read, ms);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [limit, ms]);
  return rows;
}

/** "4 minutes ago", from a block timestamp: a duration, never a time of day. */
export function ago(ts: number, now = Date.now() / 1000): string {
  const s = Math.max(0, Math.round(now - ts));
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}
