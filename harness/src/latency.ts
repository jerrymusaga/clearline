/**
 * Latency harness: opens real orders and times the full loop
 *   origin event -> Reactive (Lasna react tx) -> destination callback.
 *
 *   npm run latency -- --count 50                       # local devnet
 *   npm run latency -- --network testnet --count 200 --amount 0.5
 *   npm run latency -- --direction base-uni --burst 10  # 10 concurrent orders per round
 *   npm run latency -- --direction balanced --count 300 --amount 0.5-20  # each round from the fuller side
 *
 * Every row records the three transaction hashes, so each measurement can be checked on an
 * explorer. Two clocks are reported and never mixed:
 *   - wall clock (ms, this machine): submit -> origin receipt -> Delivered log seen
 *   - chain clock (s, block timestamps): origin block -> Lasna block -> destination block
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseAbi, parseUnits } from "viem";
import { amountPicker, arg, loadNetwork, sleep } from "./config.js";
import type { LegClients } from "./clients.js";
import { makeCtx, ensureFunds, measureOrder, usdcBalance } from "./measure.js";
import { summarize, printSummary, type Row, COLUMNS } from "./report.js";

const net = loadNetwork();
const ctx = makeCtx(net);
const count = Number(arg("count", "10"));
const direction = arg("direction", "both");
const amounts = amountPicker(arg("amount", "1"));
const intervalMs = Number(arg("interval", "1500"));
const windowS = Number(arg("window", "300"));
const timeoutS = Number(arg("timeout", "120"));
const burst = Number(arg("burst", "1"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out = resolve(import.meta.dirname, "..", "results", arg("out", `latency-${net.name}-${stamp}.csv`));

// --direction balanced: each round sends from the chain where the wallet holds more USDC, so a long run with
// varied amounts never drains one side; the paying pool must hold the round's total with room to spare.
const balanced = direction === "balanced";
const poolAbi = parseAbi(["function liquidity() view returns (uint256)"]);
async function pickBalanced(base: LegClients, uni: LegClients, total: bigint): Promise<[LegClients, LegClients]> {
  const [bb, ub, bl, ul] = await Promise.all([
    usdcBalance(base), usdcBalance(uni),
    base.client.readContract({ address: base.leg.spoke, abi: poolAbi, functionName: "liquidity" }),
    uni.client.readContract({ address: uni.leg.spoke, abi: poolAbi, functionName: "liquidity" }),
  ]);
  const fits = (from: bigint, pool: bigint) => from >= total && pool >= (total * 11n) / 10n;
  const order: Array<[LegClients, LegClients, boolean]> =
    bb >= ub ? [[base, uni, fits(bb, ul)], [uni, base, fits(ub, bl)]] : [[uni, base, fits(ub, bl)], [base, uni, fits(bb, ul)]];
  const ok = order.find((x) => x[2]);
  if (!ok) throw new Error("neither side can carry this round: the wallet or the paying pool is short");
  return [ok[0], ok[1]];
}

async function main() {
  mkdirSync(resolve(out, ".."), { recursive: true });
  writeFileSync(out, COLUMNS.join(",") + "\n");
  const { base, uni } = ctx;
  const dirs: Array<[LegClients, LegClients]> =
    direction === "base-uni" ? [[base, uni]] : direction === "uni-base" ? [[uni, base]] : [[base, uni], [uni, base]];
  for (const [o] of dirs) await ensureFunds(ctx, o, amounts.max * BigInt(count * burst + 1));

  console.log(`network ${net.name} | ${count} rounds x ${burst} | ${amounts.label} | ${direction}`);
  const rows: Row[] = [];
  for (let r = 0; r < count; r++) {
    const picked = Array.from({ length: burst }, () => amounts.next());
    const [o, d] = balanced ? await pickBalanced(base, uni, picked.reduce((x, y) => x + y, 0n)) : dirs[r % dirs.length];
    const batch = await Promise.all(picked.map((amount, k) => measureOrder(ctx, r * burst + k, o, d, amount, windowS, timeoutS)));
    for (const row of batch) {
      rows.push(row);
      appendFileSync(out, COLUMNS.map((c) => String(row[c])).join(",") + "\n");
      console.log(
        `#${row.i} ${row.direction} ${row.outcome}${row.instant ? "" : " (delayed path)"} | user-felt ${row.userFeltMs} ms` +
          ` (inclusion ${row.inclusionMs} + reactive ${row.afterInclusionMs}) | chain ${row.chainLoopS}s`,
      );
    }
    if (r < count - 1) await sleep(intervalMs);
  }
  printSummary(summarize(rows));
  console.log(`\nrows: ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
