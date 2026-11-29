// Every callback the v6 hub sent for an order, from its StageChanged events: how many were re-sends,
// and whether every order still reached an end. Writes harness/results/callbacks-testnet.json.
import { writeFileSync } from "node:fs";
import { parseAbi } from "viem";
import { lasnaClient } from "./clients.js";
import { resolve } from "node:path";
import { loadNetwork, ROOT } from "./config.js";

const RESULTS = resolve(ROOT, "harness", "results");

const net = loadNetwork("testnet");
const lasna = lasnaClient(net);
const abi = parseAbi([
  "event StageChanged(bytes32 indexed orderId, uint8 stage, uint8 attempt)",
  "event OrderStuck(bytes32 indexed orderId, uint8 stage)",
]);
const STAGES = ["None", "Delayed", "Delivering", "Queued", "Expiring", "Settling", "Refunding", "Settled", "Refunded", "Stuck", "WrittenOff", "Confirming", "Dropped"];
const END = new Set([7, 8, 10, 12]); // Settled, Refunded, WrittenOff, Dropped
// stages that send a callback to a vault
const SENDS = new Set([2, 4, 5, 6, 11]); // Delivering, Expiring, Settling, Refunding, Confirming

// the hub's first block: binary search on its code
let lo = 0n, hi = await lasna.getBlockNumber();
const head = hi;
while (lo < hi) {
  const mid = (lo + hi) / 2n;
  const code = await lasna.getCode({ address: net.hub, blockNumber: mid }).catch(() => undefined);
  if (code && code !== "0x") hi = mid;
  else lo = mid + 1n;
}
console.log(`hub deployed at Lasna block ${lo}, head ${head}`);

const changes: { orderId: string; stage: number; attempt: number; tx: string; block: bigint }[] = [];
const stuck: string[] = [];
const STEP = 5000n;
for (let from = lo; from <= head; from += STEP) {
  const to = from + STEP - 1n > head ? head : from + STEP - 1n;
  for (let tries = 0; ; tries++) {
    try {
      const logs = await lasna.getLogs({ address: net.hub, events: abi, fromBlock: from, toBlock: to });
      for (const l of logs) {
        if (l.eventName === "StageChanged") changes.push({ orderId: l.args.orderId!, stage: Number(l.args.stage), attempt: Number(l.args.attempt), tx: l.transactionHash!, block: l.blockNumber! });
        else stuck.push(l.args.orderId!);
      }
      break;
    } catch (e) {
      if (tries > 4) throw e;
      await new Promise((r) => setTimeout(r, 1000 * (tries + 1)));
    }
  }
}

const sends = changes.filter((c) => SENDS.has(c.stage));
const resends = sends.filter((c) => c.attempt > 1);
const orders = new Map<string, number>();
for (const c of changes) orders.set(c.orderId, c.stage);
const ended = [...orders.values()].filter((s) => END.has(s)).length;
const open = [...orders.entries()].filter(([, s]) => !END.has(s));
const finals: Record<string, number> = {};
for (const s of orders.values()) finals[STAGES[s]] = (finals[STAGES[s]] ?? 0) + 1;
const paths: Record<string, number> = {};
for (const id of orders.keys()) {
  const seq = changes.filter((c) => c.orderId === id).map((c) => STAGES[c.stage]).join(" > ");
  paths[seq] = (paths[seq] ?? 0) + 1;
}
const byStage: Record<string, { sent: number; resent: number }> = {};
for (const c of sends) {
  const k = STAGES[c.stage];
  byStage[k] ??= { sent: 0, resent: 0 };
  byStage[k].sent++;
  if (c.attempt > 1) byStage[k].resent++;
}
const result = {
  note: "Every callback the v6 hub sent for a transfer order, counted from its StageChanged events (attempt > 1 is a re-send after no acknowledgement within retryAfter). An order ends Settled, Refunded, WrittenOff or Dropped; any other last stage is still open.",
  hub: net.hub,
  fromBlock: lo.toString(),
  toBlock: head.toString(),
  orders: orders.size,
  ended,
  open: open.map(([id, s]) => ({ orderId: id, stage: STAGES[s] })),
  callbacks: sends.length,
  resent: resends.length,
  stuck: stuck.length,
  finals,
  paths,
  byStage,
  resends: resends.map((c) => ({ orderId: c.orderId, stage: STAGES[c.stage], attempt: c.attempt, tx: c.tx })),
};
writeFileSync(`${RESULTS}/callbacks-testnet.json`, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ orders: result.orders, ended, open: result.open.length, callbacks: result.callbacks, resent: result.resent, stuck: result.stuck, finals, paths }, null, 1));
