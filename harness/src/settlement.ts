// For each of the 100 recorded v6 transfers: how long after the payout the escrow settled into the
// origin's pool, i.e. how soon the liquidity that paid was whole again. Writes harness/results/settlement-testnet.json.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { parseAbi, type Hex } from "viem";
import { legClients } from "./clients.js";
import { resolve } from "node:path";
import { loadNetwork, ROOT } from "./config.js";

const RESULTS = resolve(ROOT, "harness", "results");

const net = loadNetwork("testnet");
const legs = { base: legClients(net.base, net.keys[0]), uni: legClients(net.uni, net.keys[0]) };
const settled = parseAbi(["event Settled(bytes32 indexed orderId, uint256 amount)"])[0];
const dir = RESULTS;
// the timed batch on the current contracts; older deployments keep their CSVs in their own folders
const files = readdirSync(dir).filter((f) => /^latency-testnet-.*\.csv$/.test(f)).sort();
const rows: { orderId: Hex; from: "base" | "uni"; openBlock: bigint; openTs: number; deliverTs: number; deliverTx: string }[] = [];
for (const f of files) {
  const [head, ...lines] = readFileSync(`${dir}/${f}`, "utf8").trim().split("\n");
  const cols = head.split(",");
  for (const line of lines) {
    const v = Object.fromEntries(line.split(",").map((x, i) => [cols[i], x]));
    if (v.outcome !== "delivered") continue;
    rows.push({ orderId: v.orderId as Hex, from: v.direction.startsWith("base") ? "base" : "uni", openBlock: BigInt(v.openBlock), openTs: Number(v.openTs), deliverTs: Number(v.deliverTs), deliverTx: v.deliverTx });
  }
}
console.log(`${rows.length} transfers`);
const out: { orderId: string; from: string; settleTx: string; afterPayout: number; afterOpen: number }[] = [];
for (const r of rows) {
  const leg = legs[r.from];
  let log;
  for (let from = r.openBlock; !log && from < r.openBlock + 1200n; from += 200n) {
    for (let tries = 0; ; tries++) {
      try {
        log = (await leg.client.getLogs({ address: leg.leg.spoke, event: settled, args: { orderId: r.orderId }, fromBlock: from, toBlock: from + 199n }))[0];
        break;
      } catch (e) {
        if (tries > 5) throw e;
        await new Promise((ok) => setTimeout(ok, 1500 * (tries + 1)));
      }
    }
    await new Promise((ok) => setTimeout(ok, 150));
  }
  if (!log) {
    console.log(`no settlement found for ${r.orderId}`);
    continue;
  }
  const ts = Number((await leg.client.getBlock({ blockNumber: log.blockNumber! })).timestamp);
  out.push({ orderId: r.orderId, from: r.from, settleTx: log.transactionHash!, afterPayout: ts - r.deliverTs, afterOpen: ts - r.openTs });
}
const s = out.map((x) => x.afterPayout).sort((a, b) => a - b);
const t = out.map((x) => x.afterOpen).sort((a, b) => a - b);
const med = (a: number[]) => (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2);
const file = {
  note: "For the 100 timed v6 transfers: seconds from the payout's block on the destination to the escrow's Settled block on the origin (both by block timestamps, two chains' clocks), and from the deposit to that settlement. After settlement the origin's pool holds the deposit, so the liquidity that paid is whole again.",
  count: out.length,
  afterPayout: { median: med(s), fastest: s[0], slowest: s[s.length - 1] },
  afterOpen: { median: med(t), fastest: t[0], slowest: t[t.length - 1] },
  runs: out,
};
writeFileSync(`${dir}/settlement-testnet.json`, JSON.stringify(file, null, 2) + "\n");
console.log(JSON.stringify({ count: file.count, afterPayout: file.afterPayout, afterOpen: file.afterOpen }));
