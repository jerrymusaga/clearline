/**
 * Record the hub's RouteRepriced events: each one is the hub changing a route's fee because the
 * destination's share of the pool's free liquidity moved to another tier.
 *
 *   npm run requotes -- --network testnet --blocks 900
 *
 * Merged into results/requotes-<network>.json, which `npm run judges` turns into a table.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Hex } from "viem";
import { hubAbi } from "./abi.js";
import { arg, loadNetwork } from "./config.js";
import { blockAt, ev, logsSince, makeCtx, type Ctx } from "./measure.js";

export type Requote = { tx: Hex; block: number; ts: number; origin: number; dst: number; feeBps: number; dstRatio: number };

export async function recordRequotes(ctx: Ctx, fromBlock: bigint): Promise<Requote[]> {
  const logs = await logsSince(ctx.lasna, { address: ctx.net.hub, event: ev(hubAbi, "RouteRepriced") }, fromBlock);
  const found: Requote[] = [];
  for (const l of logs as any[]) {
    found.push({
      tx: l.transactionHash, block: Number(l.blockNumber), ts: Number((await blockAt(ctx.lasna, l.blockNumber)).timestamp),
      origin: Number(l.args.originChainId), dst: Number(l.args.dstChainId), feeBps: Number(l.args.feeBps), dstRatio: Number(l.args.dstRatio),
    });
  }
  const file = resolve(import.meta.dirname, "..", "results", `requotes-${ctx.net.name}.json`);
  mkdirSync(resolve(file, ".."), { recursive: true });
  const before: { hub: string; requotes: Requote[] } = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { hub: ctx.net.hub, requotes: [] };
  const kept = before.hub === ctx.net.hub ? before.requotes : []; // a new deployment starts a new record
  const key = (r: Requote) => `${r.tx}:${r.origin}:${r.dst}`;
  const merged = [...new Map([...kept, ...found].map((r) => [key(r), r])).values()].sort((a, b) => a.block - b.block);
  writeFileSync(file, JSON.stringify({ hub: ctx.net.hub, requotes: merged }, null, 2));
  return merged;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ctx = makeCtx(loadNetwork());
  const head = await ctx.lasna.getBlockNumber();
  const all = await recordRequotes(ctx, head - BigInt(arg("blocks", "900")));
  console.log(`${all.length} requotes on record for hub ${ctx.net.hub}`);
}
