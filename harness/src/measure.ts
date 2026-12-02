/**
 * Shared order mechanics for the latency harness, the traffic bot and the paths script:
 * open an order, wait for its outcome, time every leg, and reconstruct its on-chain timeline.
 */
import { formatEther, parseEther, parseEventLogs, maxUint256, type AbiEvent, type Address, type Hex, type PublicClient } from "viem";
import { erc20Abi, payableAbi, spokeAbi, hubAbi, STAGES } from "./abi.js";
import type { Network } from "./config.js";
import { sleep } from "./config.js";
import { legClients, lasnaClient, type LegClients } from "./clients.js";
import type { Row } from "./report.js";

export type Ctx = { net: Network; lasna: PublicClient; base: LegClients; uni: LegClients };

export function makeCtx(net: Network, key: Hex = net.keys[0]): Ctx {
  return { net, lasna: lasnaClient(net), base: legClients(net.base, key), uni: legClients(net.uni, key) };
}

export function ev(abi: readonly unknown[], name: string): AbiEvent {
  const e = (abi as AbiEvent[]).find((x) => x.type === "event" && x.name === name);
  if (!e) throw new Error(`event ${name} not in ABI`);
  return e;
}

/** Make sure `c` can spend `need` on its spoke (minting first on the local devnet). */
export async function ensureFunds(ctx: Ctx, c: LegClients, need: bigint) {
  if (ctx.net.mintable) {
    const bal = await c.client.readContract({ address: c.leg.token, abi: erc20Abi, functionName: "balanceOf", args: [c.account.address] });
    if (bal < need) {
      const h = await c.wallet.writeContract({ chain: null, account: c.account, address: c.leg.token, abi: erc20Abi, functionName: "mint", args: [c.account.address, need * 2n] });
      await c.client.waitForTransactionReceipt({ hash: h });
    }
  }
  const allowance = await c.client.readContract({ address: c.leg.token, abi: erc20Abi, functionName: "allowance", args: [c.account.address, c.leg.spoke] });
  if (allowance < need) {
    const h = await c.wallet.writeContract({ chain: null, account: c.account, address: c.leg.token, abi: erc20Abi, functionName: "approve", args: [c.leg.spoke, maxUint256] });
    await c.client.waitForTransactionReceipt({ hash: h });
  }
}

export async function usdcBalance(c: LegClients): Promise<bigint> {
  return c.client.readContract({ address: c.leg.token, abi: erc20Abi, functionName: "balanceOf", args: [c.account.address] });
}

type LogFilter = { address: Address; event: AbiEvent; args?: Record<string, unknown> };

// Public RPCs cap eth_getLogs ranges: Base Sepolia at 200 blocks (40 seconds), Unichain Sepolia at 1000.
const LOG_RANGE = 190n;
const LOG_OVERLAP = 10n;

/**
 * Returns a function that, each time it is called, returns every matching log seen since `fromBlock`.
 * Built for polling loops on public RPCs: it remembers how far it has scanned so a long wait never
 * asks for more than LOG_RANGE blocks at once, and a node that is briefly behind (it rejects a block
 * it has not seen yet) just means "nothing new this time".
 */
export function watchLogs(client: PublicClient, filter: LogFilter, fromBlock: bigint): () => Promise<any[]> {
  let cursor = fromBlock;
  let chunked = false;
  const seen = new Map<string, any>();
  const keep = (logs: any[]) => logs.forEach((l) => seen.set(`${l.transactionHash}:${l.logIndex}`, l));
  return async () => {
    try {
      if (!chunked) {
        try {
          keep(await client.getLogs({ ...filter, fromBlock: cursor } as any));
          return [...seen.values()];
        } catch (e) {
          const msg = String((e as any)?.details ?? (e as any)?.message ?? "");
          if (!/range|limit/i.test(msg)) return [...seen.values()];
          chunked = true;
        }
      }
      const head = await client.getBlockNumber();
      while (cursor <= head) {
        const toBlock = cursor + LOG_RANGE < head ? cursor + LOG_RANGE : head;
        keep(await client.getLogs({ ...filter, fromBlock: cursor, toBlock } as any));
        if (toBlock === head) {
          const back = head > LOG_OVERLAP ? head - LOG_OVERLAP : 0n;
          if (back > cursor) cursor = back;
          break;
        }
        cursor = toBlock + 1n;
      }
    } catch {
      // behind or rate-limited: the next call resumes from the same cursor
    }
    return [...seen.values()];
  };
}

/** One-shot version of `watchLogs`, retried a few times so a lagging node does not hide recent logs. */
export async function logsSince(client: PublicClient, filter: LogFilter, fromBlock: bigint): Promise<any[]> {
  const poll = watchLogs(client, filter, fromBlock);
  let logs = await poll();
  for (let attempt = 0; attempt < 3 && logs.length === 0; attempt++) {
    await sleep(250);
    logs = await poll();
  }
  return logs;
}

/** Public RPCs are load-balanced: a node can serve a receipt or log before it can serve that block. */
export async function blockAt(client: PublicClient, blockNumber: bigint) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.getBlock({ blockNumber });
    } catch (e) {
      if (attempt >= 30) throw e;
      await sleep(200);
    }
  }
}

export type Opened = {
  orderId: Hex;
  openTx: Hex;
  openBlock: bigint;
  openTs: number;
  submitMs: number;
  includedMs: number;
  destFrom: bigint;
  lasnaFrom: bigint;
  originFrom: bigint;
};

const SYSTEM: Address = "0x8888888888888888888888888888888888888888";
/** One order cost the hub about 0.1 REACT in reactions on Lasna (measured over 10 orders). */
const HUB_MIN_PER_ORDER = parseEther(process.env.HUB_MIN_REACT ?? "0.12");

/** Below this much lREACT (reserves plus balance), every run stops before it opens another order. */
export const HUB_FLOOR = parseEther(process.env.HUB_FLOOR ?? "0.5");

/**
 * Refuse to start anything a reactive contract cannot follow. Reactive Network delivers nothing to a
 * contract in debt, and an event emitted meanwhile is not delivered later, so an order opened then
 * would sit in escrow, unknown to the hub, until someone announced it again (`npm run announce`).
 * Reactive charges a contract's reserves on the system contract first, then its balance: both count.
 * On 2026-11-29 a benchmark that checked neither drained the hub into debt in about an hour.
 */
export async function assertFunded(lasna: Ctx["lasna"], who: Address, name: string, floor = HUB_FLOOR) {
  // Lasna's RPC drops requests now and then: retry a read rather than count a failed one as zero, which
  // once stopped a campaign over a hub that held 103 REACT in reserves.
  const read = async <T>(f: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await f();
      } catch (e) {
        if (attempt >= 5) throw e;
        await sleep(1000 * attempt);
      }
    }
  };
  const [balance, reserves, debt] = await Promise.all([
    read(() => lasna.getBalance({ address: who })),
    read(() => lasna.readContract({ address: SYSTEM, abi: payableAbi, functionName: "reserves", args: [who] })),
    read(() => lasna.readContract({ address: SYSTEM, abi: payableAbi, functionName: "debt", args: [who] })),
  ]);
  if (debt > 0n) throw new Error(`${name} owes ${formatEther(debt)} REACT and is not reacting: fund it (system depositTo) before going on`);
  if (balance + reserves < floor) {
    throw new Error(`${name} holds ${formatEther(balance + reserves)} REACT, under the ${formatEther(floor)} floor: fund it before going on`);
  }
}

export async function assertHubCanReact(ctx: Ctx) {
  await assertFunded(ctx.lasna, ctx.net.hub, "the hub", HUB_FLOOR > HUB_MIN_PER_ORDER ? HUB_FLOOR : HUB_MIN_PER_ORDER);
}

export async function openOrder(
  ctx: Ctx, o: LegClients, d: LegClients, amount: bigint, windowS: number, opts: { evenIfHubCannotReact?: boolean } = {},
): Promise<Opened> {
  if (!opts.evenIfHubCannotReact) await assertHubCanReact(ctx);
  const [destFrom, lasnaFrom, originFrom] = await Promise.all([
    d.client.getBlockNumber(), ctx.lasna.getBlockNumber(), o.client.getBlockNumber(),
  ]);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + windowS);
  const submitMs = Date.now();
  const openTx = await o.wallet.writeContract({
    chain: null, account: o.account, address: o.leg.spoke, abi: spokeAbi, functionName: "open",
    args: [BigInt(d.leg.chain.id), d.account.address, amount, deadline],
  });
  const receipt = await o.client.waitForTransactionReceipt({ hash: openTx, pollingInterval: 50 });
  const includedMs = Date.now();
  if (receipt.status !== "success") throw new Error(`open reverted: ${openTx}`);
  const opened = parseEventLogs({ abi: spokeAbi, logs: receipt.logs, eventName: "OrderOpened" })[0];
  if (!opened) throw new Error(`open tx ${openTx} emitted no OrderOpened`);
  const block = await blockAt(o.client, receipt.blockNumber);
  return {
    orderId: opened.args.orderId, openTx, openBlock: receipt.blockNumber, openTs: Number(block.timestamp),
    submitMs, includedMs, destFrom, lasnaFrom, originFrom,
  };
}

export type Outcome = { outcome: Row["outcome"]; deliveredMs: number; deliverTx: Hex | ""; deliverBlock: bigint };

/** Poll the destination until the order is paid or expired. */
export async function waitOutcome(d: LegClients, orderId: Hex, fromBlock: bigint, startedMs: number, timeoutS: number): Promise<Outcome> {
  const paidLogs = watchLogs(d.client, { address: d.leg.spoke, event: ev(spokeAbi, "Delivered"), args: { orderId } }, fromBlock);
  const expiredLogs = watchLogs(d.client, { address: d.leg.spoke, event: ev(spokeAbi, "Expired"), args: { orderId } }, fromBlock);
  while (Date.now() - startedMs < timeoutS * 1000) {
    const [paid, expired] = await Promise.all([paidLogs(), expiredLogs()]);
    if (paid.length > 0) {
      return { outcome: "delivered", deliveredMs: Date.now(), deliverTx: paid[0].transactionHash!, deliverBlock: paid[0].blockNumber! };
    }
    if (expired.length > 0) return { outcome: "expired", deliveredMs: 0, deliverTx: "", deliverBlock: 0n };
    await sleep(50);
  }
  return { outcome: "timeout", deliveredMs: 0, deliverTx: "", deliverBlock: 0n };
}

/** Wait for a log on `c`'s spoke matching `event` and `args`. */
export async function waitLog(c: LegClients, event: string, args: Record<string, unknown>, fromBlock: bigint, timeoutS: number) {
  const started = Date.now();
  const poll = watchLogs(c.client, { address: c.leg.spoke, event: ev(spokeAbi, event), args }, fromBlock);
  while (Date.now() - started < timeoutS * 1000) {
    const logs = await poll();
    if (logs.length > 0) return logs[0];
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${event} on ${c.leg.key}`);
}

/** Open one order and time every leg. */
export async function measureOrder(ctx: Ctx, i: number, o: LegClients, d: LegClients, amount: bigint, windowS: number, timeoutS: number): Promise<Row> {
  const op = await openOrder(ctx, o, d, amount, windowS);
  const out = await waitOutcome(d, op.orderId, op.destFrom, op.submitMs, timeoutS);
  const deliverBlock = out.deliverBlock > 0n ? await blockAt(d.client, out.deliverBlock) : undefined;

  // The hub reacted before the destination paid, but this RPC node may not have indexed it yet.
  let reacted: any;
  for (let attempt = 0; attempt < 25 && !reacted; attempt++) {
    if (attempt > 0) await sleep(200);
    const stageLogs = await logsSince(
      ctx.lasna, { address: ctx.net.hub, event: ev(hubAbi, "StageChanged"), args: { orderId: op.orderId } }, op.lasnaFrom,
    );
    reacted = stageLogs[0];
  }
  const lasnaBlock = reacted ? await blockAt(ctx.lasna, reacted.blockNumber) : undefined;
  const instant = reacted ? Number(reacted.args.stage) === 2 : false;

  const lasnaTs = lasnaBlock ? Number(lasnaBlock.timestamp) : 0;
  const deliverTs = deliverBlock ? Number(deliverBlock.timestamp) : 0;
  return {
    i, direction: `${o.leg.key}->${d.leg.key}`, orderId: op.orderId, amount: Number(amount) / 1e6, outcome: out.outcome, instant,
    openTx: op.openTx, openBlock: Number(op.openBlock), openTs: op.openTs,
    lasnaTx: reacted?.transactionHash ?? "", lasnaBlock: lasnaBlock ? Number(lasnaBlock.number) : 0, lasnaTs,
    deliverTx: out.deliverTx, deliverBlock: Number(out.deliverBlock), deliverTs,
    submitMs: op.submitMs, includedMs: op.includedMs, deliveredMs: out.deliveredMs,
    userFeltMs: out.deliveredMs ? out.deliveredMs - op.submitMs : -1,
    inclusionMs: op.includedMs - op.submitMs,
    afterInclusionMs: out.deliveredMs ? out.deliveredMs - op.includedMs : -1,
    chainLoopS: deliverTs ? deliverTs - op.openTs : -1,
    reactLegS: lasnaTs ? lasnaTs - op.openTs : -1,
    callbackLegS: deliverTs && lasnaTs ? deliverTs - lasnaTs : -1,
  };
}

// ---------------------------------------------------------------------------- timelines

export type Chain = "base" | "uni" | "lasna";
export type Entry = { chain: Chain; label: string; tx: Hex; block: number; ts: number; rank: number };

/** Logical order of steps, to break ties between entries in the same second. */
const HUB_RANK: Record<string, number> = {
  Delayed: 1, Confirming: 1.4, Delivering: 2, Queued: 4, Expiring: 5, Settling: 8, Refunding: 8, Settled: 10, Refunded: 10, Stuck: 11, WrittenOff: 12,
};

const blockTs = new Map<string, number>();
async function ts(client: PublicClient, chain: Chain, block: bigint): Promise<number> {
  const k = `${chain}:${block}`;
  if (!blockTs.has(k)) blockTs.set(k, Number((await blockAt(client, block)).timestamp));
  return blockTs.get(k)!;
}

async function entriesFrom(
  client: PublicClient, chain: Chain, logs: any[], label: (l: any) => string, rank: (l: any) => number,
): Promise<Entry[]> {
  return Promise.all(logs.map(async (l) => ({
    chain, label: label(l), tx: l.transactionHash as Hex, block: Number(l.blockNumber),
    ts: await ts(client, chain, l.blockNumber), rank: rank(l),
  })));
}

/** Wait until the hub records `stage` for the order (its closing step lands a block after the origin's). */
export async function waitHubStage(ctx: Ctx, orderId: Hex, stage: number, timeoutS = 60) {
  const started = Date.now();
  while (Date.now() - started < timeoutS * 1000) {
    const s = await ctx.lasna
      .readContract({ address: ctx.net.hub, abi: hubAbi, functionName: "stageOf", args: [orderId] })
      .catch(() => -1);
    if (Number(s) === stage) return;
    await sleep(300);
  }
}

/** Every on-chain step of one order across the three chains, in time order. */
export async function orderTimeline(ctx: Ctx, orderId: Hex, o: LegClients, d: LegClients, op: Opened): Promise<Entry[]> {
  const q = (c: LegClients, name: string, from: bigint) =>
    logsSince(c.client, { address: c.leg.spoke, event: ev(spokeAbi, name), args: { orderId } as any }, from);
  const [opened, settled, refunded, queued, delivered, expired, stages, confirmed] = await Promise.all([
    q(o, "OrderOpened", op.originFrom), q(o, "Settled", op.originFrom), q(o, "Refunded", op.originFrom),
    q(d, "Queued", op.destFrom), q(d, "Delivered", op.destFrom), q(d, "Expired", op.destFrom),
    logsSince(ctx.lasna, { address: ctx.net.hub, event: ev(hubAbi, "StageChanged"), args: { orderId } }, op.lasnaFrom),
    logsSince(o.client, { address: o.leg.spoke, event: ev(spokeAbi, "Confirmed"), args: { key: orderId } as any }, op.originFrom),
  ]);
  const o_ = o.leg.key, d_ = d.leg.key;
  const bySolver = delivered.length > 0 && BigInt((delivered[0] as any).args.filler) !== 0n;
  // Plain-English labels for the hub's stage changes, using the previous stage for context.
  const stageLabel = new Map<string, string>();
  let prev = "";
  for (const l of stages as any[]) {
    const st = STAGES[Number(l.args.stage)];
    const retry = Number(l.args.attempt) > 1;
    const label =
      st === "Delayed" ? "hub reacts: over the instant budget, holds for the finality delay"
      : st === "Confirming" ? "hub: finality delay over, asks the origin to confirm the escrow"
      : st === "Delivering" && retry ? "hub: re-sends the payout request (retry)"
      : st === "Delivering" && prev === "Confirming" ? "hub reacts: escrow confirmed, requests the payout"
      : st === "Delivering" && prev === "Delayed" ? "hub: finality delay over, requests the payout"
      : st === "Delivering" ? "hub reacts: requests the payout on the destination"
      : st === "Queued" ? "hub: notes the payout is queued"
      : st === "Expiring" ? "hub: deadline passed, asks the destination to expire it"
      : st === "Settling" && bySolver ? "hub reacts: sees the fill, releases the escrow to the solver on the origin"
      : st === "Settling" ? "hub reacts: releases the escrow into the pool on the origin"
      : st === "Refunding" ? "hub reacts: requests the full refund on the origin"
      : st === "Settled" ? "hub: order closed (settled)"
      : st === "Refunded" ? "hub: order closed (refunded)"
      : `hub: ${st}`;
    stageLabel.set(`${l.transactionHash}:${l.logIndex}`, label);
    prev = st;
  }
  const all = [
    ...(await entriesFrom(o.client, o_, opened.slice(0, 1), () => "OrderOpened: user escrows on origin", () => 0)),
    ...(await entriesFrom(ctx.lasna, "lasna", stages,
      (l) => stageLabel.get(`${l.transactionHash}:${l.logIndex}`)!,
      (l) => HUB_RANK[STAGES[Number(l.args.stage)]] ?? 6)),
    ...(await entriesFrom(o.client, o_, confirmed.slice(0, 1), () => "Confirmed: the origin still holds the escrow", () => 1.6)),
    ...(await entriesFrom(d.client, d_, queued.slice(0, 1), () => "Queued: destination short of liquidity", () => 3)),
    ...(await entriesFrom(d.client, d_, delivered.slice(0, 1), () => bySolver ? "Delivered: a solver paid the recipient from its own funds" : "Delivered: recipient paid on destination", () => 7)),
    ...(await entriesFrom(d.client, d_, expired.slice(0, 1), () => "Expired: destination will never pay", () => 7)),
    ...(await entriesFrom(o.client, o_, settled.slice(0, 1), () => bySolver ? "Settled: escrow paid to the solver" : "Settled: escrow joins pool liquidity", () => 9)),
    ...(await entriesFrom(o.client, o_, refunded.slice(0, 1), () => "Refunded: full amount back to sender", () => 9)),
  ];
  return all.sort((a, b) => a.ts - b.ts || a.rank - b.rank);
}
