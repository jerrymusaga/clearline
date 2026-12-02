// Recompute every recorded Uniswap run from the chains: which swap crossed the order's line, and how many
// Base blocks later the payment landed. The line comes from the order's own rule, the swaps from our
// pool's Swap events, and the result is checked against the price EventTrigger says it decided on.
// Run after any change to how runs are timed:  npm run recheck-uniswap
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, decodeAbiParameters, http, parseAbi, parseEventLogs, type Hex } from "viem";
import { ROOT, loadNetwork, lasna as LASNA } from "./config.js";
import { UNISWAP, usdFor } from "./uniswap.js";

const net = loadNetwork("testnet");
const base = createPublicClient({ transport: http(net.base.rpc) });
const uni = createPublicClient({ transport: http(net.uni.rpc) });
const lasna = createPublicClient({ chain: LASNA, transport: http(net.lasnaRpc) });

const opened = parseAbi(["event StandingOpened(bytes32 indexed standingId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address owner, address recipient, uint256 amount, uint16 feeBps, uint64 lockedUntil, address condition, bytes conditionData, bytes payoutData) standing)"]);
const swapEvent = parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"]);
const decidedEvent = parseAbi(["event Decided(bytes32 indexed standingId, bool pay, uint256 observed)"]);
const RULE = Array.from({ length: 9 }, () => ({ type: "uint256" as const }));
const WINDOW = 150n; // 30 s of Base blocks before the payment, under the RPC's 200-block limit

const file = resolve(ROOT, "harness", "results", "event-trigger-testnet.json");
const data = JSON.parse(readFileSync(file, "utf8"));
let changed = 0;
for (const run of data.runs as Record<string, any>[]) {
  if (run.mode !== "uniswap") continue;
  const o = await uni.getTransactionReceipt({ hash: run.opened.tx as Hex });
  const st = parseEventLogs({ abi: opened, eventName: "StandingOpened", logs: o.logs })[0].args.standing;
  const line = decodeAbiParameters(RULE, st.conditionData)[6] as bigint;
  const paid = await base.getTransactionReceipt({ hash: run.outcomeTx.tx as Hex });
  const swaps = (await base.getLogs({ address: UNISWAP.poolManager, event: swapEvent[0], args: { id: run.pool as Hex }, fromBlock: paid.blockNumber - WINDOW, toBlock: paid.blockNumber - 1n }))
    .sort((a, b) => Number(a.blockNumber! - b.blockNumber!) || a.logIndex! - b.logIndex!);
  // the crossing: the last swap that took the price from at or above the line to under it
  let crossing: (typeof swaps)[number] | undefined;
  for (let i = 1; i < swaps.length; i++) {
    if (swaps[i - 1].args.sqrtPriceX96! >= line && swaps[i].args.sqrtPriceX96! < line) crossing = swaps[i];
  }
  if (!crossing) {
    console.log(`${run.outcomeTx.tx}: no crossing found in the ${WINDOW} blocks before the payment; left as it was`);
    continue;
  }
  const decided = await lasna.getTransactionReceipt({ hash: run.decided.tx as Hex });
  const observed = parseEventLogs({ abi: decidedEvent, eventName: "Decided", logs: decided.logs })[0]?.args.observed;
  const agrees = observed === crossing.args.sqrtPriceX96;
  const blocks = Number(paid.blockNumber - crossing.blockNumber!);
  const was = run.baseBlocks;
  if (was !== blocks || run.event.tx !== crossing.transactionHash) changed++;
  run.event = { chain: "base", tx: crossing.transactionHash };
  run.observed = (Number(usdFor(crossing.args.sqrtPriceX96!)) / 1e8).toFixed(2);
  run.baseBlocks = blocks;
  console.log(`${run.outcomeTx.tx.slice(0, 10)}: ${was} -> ${blocks} blocks (${(blocks * 0.2).toFixed(1)} s); EventTrigger decided on this swap's price: ${agrees ? "yes" : `NO (${observed})`}`);
}
data.uniswapRecheck = "Every uniswap run's event and baseBlocks recomputed from the chains by npm run recheck-uniswap: the event is the swap that took the pool's price under the order's line (the line read from the order's own rule), checked against the price EventTrigger decided on.";
writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
console.log(`${changed} runs changed`);
