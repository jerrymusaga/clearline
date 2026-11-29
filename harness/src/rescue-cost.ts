// What each of the 10 v6 rescues paid Clearline, from StandingReleased(amount, amountOut) in its Lasna
// transaction, against what a Morpho liquidation of the same debt would have taken (the liquidation
// incentive at the market's 86% LLTV).
import { readFileSync, writeFileSync } from "node:fs";
import { parseAbi, parseEventLogs, type Hex } from "viem";
import { lasnaClient } from "./clients.js";
import { resolve } from "node:path";
import { loadNetwork, ROOT } from "./config.js";

const RESULTS = resolve(ROOT, "harness", "results");

const net = loadNetwork("testnet");
const lasna = lasnaClient(net);
const abi = parseAbi(["event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)"]);
const data = JSON.parse(readFileSync(`${RESULTS}/rescue-testnet.json`, "utf8"));
// Morpho Blue: LIF = min(1.15, 1 / (1 - 0.3 * (1 - LLTV)))
const lltv = 0.86;
const lif = Math.min(1.15, 1 / (1 - 0.3 * (1 - lltv)));
let fees = 0, repaid = 0;
const rows: { release: string; released: number; repaid: number; fee: number }[] = [];
for (const r of data.rescues) {
  const receipt = await lasna.getTransactionReceipt({ hash: r.release.tx as Hex });
  const [ev] = parseEventLogs({ abi, logs: receipt.logs });
  const amount = Number(ev.args.amount) / 1e6, out = Number(ev.args.amountOut) / 1e6;
  rows.push({ release: r.release.tx, released: amount, repaid: out, fee: amount - out });
  fees += amount - out;
  repaid += out;
  console.log(`released ${amount.toFixed(6)} paid ${out.toFixed(6)} fee ${(amount - out).toFixed(6)} (${(((amount - out) / out) * 1e4).toFixed(1)} bps)`);
}
console.log(`total repaid ${repaid.toFixed(6)} USDC, total fee ${fees.toFixed(6)} USDC (${((fees / repaid) * 1e4).toFixed(1)} bps)`);
console.log(`Morpho liquidation incentive at ${lltv * 100}% LLTV: ${((lif - 1) * 100).toFixed(2)}% of the debt repaid; on ${repaid.toFixed(2)} USDC that is ${(repaid * (lif - 1)).toFixed(4)} USDC`);
writeFileSync(
  `${RESULTS}/rescue-cost-testnet.json`,
  JSON.stringify(
    {
      note: "What each recorded rescue paid Clearline (StandingReleased amount minus amountOut, in its Lasna transaction), against what a Morpho Blue liquidation of the same debt would pay the liquidator: the liquidation incentive factor min(1.15, 1 / (1 - 0.3 * (1 - LLTV))) at the market's 86% LLTV. The rescues fire at the owner's line, before any liquidation: this compares costs, it does not claim a liquidation was avoided.",
      repaid: Number(repaid.toFixed(6)),
      fee: Number(fees.toFixed(6)),
      feeBps: Number(((fees / repaid) * 1e4).toFixed(1)),
      liquidationIncentivePct: Number(((lif - 1) * 100).toFixed(2)),
      liquidationCost: Number((repaid * (lif - 1)).toFixed(6)),
      rows,
    },
    null,
    2,
  ) + "\n",
);
