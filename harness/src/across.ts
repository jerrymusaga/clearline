/**
 * How long a solver waits to be repaid on Across, read from Ethereum mainnet instead of quoted from
 * documentation (which has said 2 hours, 90 minutes and 60 minutes at different times).
 *
 *   npm run across            writes results/across-mainnet.json
 *
 * A solver who fills on Across is repaid from a "root bundle". Bundles are proposed to the HubPool on
 * Ethereum and must then survive a challenge window (`liveness`) before they can be executed. So a fill
 * is repaid at the earliest one window after the bundle that includes it is proposed, and that bundle
 * can be up to one proposal interval away. This script reads the window from the HubPool and measures
 * the interval from its recent ProposeRootBundle events.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, http, parseAbi } from "viem";
import { mainnet } from "viem/chains";
import { arg } from "./config.js";

// Across's HubPool on Ethereum, as listed in across-protocol/contracts, deployments/mainnet/HubPool.json.
const HUB_POOL = "0xc186fA914353c44b2E33eBE05f21846F1048bEda" as const;
const abi = parseAbi([
  "function liveness() view returns (uint32)",
  "event ProposeRootBundle(uint32 challengePeriodEndTimestamp, uint8 poolRebalanceLeafCount, uint256[] bundleEvaluationBlockNumbers, bytes32 indexed poolRebalanceRoot, bytes32 indexed relayerRefundRoot, bytes32 slowRelayRoot, address indexed proposer)",
]);

const client = createPublicClient({ chain: mainnet, transport: http(arg("rpc", "https://ethereum-rpc.publicnode.com"), { timeout: 20_000 }) });
const hours = Number(arg("hours", "24"));

const liveness = await client.readContract({ address: HUB_POOL, abi, functionName: "liveness" });
const head = await client.getBlockNumber();
const from = head - BigInt(Math.round((hours * 3600) / 12)); // ~12 s per Ethereum block
const logs = await client.getContractEvents({ address: HUB_POOL, abi, eventName: "ProposeRootBundle", fromBlock: from, toBlock: head });

const times: number[] = [];
for (const log of logs) {
  const block = await client.getBlock({ blockNumber: log.blockNumber });
  times.push(Number(block.timestamp));
}
times.sort((a, b) => a - b);
const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;

const out = {
  hubPool: HUB_POOL,
  measuredAt: new Date().toISOString(),
  window: { fromBlock: Number(from), toBlock: Number(head), hours },
  livenessSeconds: liveness,
  proposals: logs.length,
  proposalIntervalSeconds: { median, min: gaps[0] ?? null, max: gaps[gaps.length - 1] ?? null },
  // Earliest repayment: the fill just makes the next bundle, then waits out the window.
  // Latest (ignoring execution time): it just misses one, waits a full interval, then the window.
  repaymentSeconds: median === null ? null : { earliest: liveness, latest: median + liveness },
};
const file = resolve(import.meta.dirname, "..", "results", "across-mainnet.json");
mkdirSync(resolve(file, ".."), { recursive: true });
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log(
  `HubPool liveness ${liveness} s; ${logs.length} bundles in ${hours} h, median interval ${median} s. ` +
    `A fill is repaid ${out.repaymentSeconds?.earliest} to ${out.repaymentSeconds?.latest} s after it lands, before execution time. Wrote ${file}`,
);
