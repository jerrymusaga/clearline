// Builds src/data/recorded.json from the evidence the harness recorded in this repository:
// deployed addresses, timed transfers (with their three transaction hashes), the recorded flows
// and the fee changes. The app shows nothing that is not in these files or read live from a chain.
//
//   npm run data                     testnet (committed)
//   npm run data -- --network local  local devnet (src/data/local.json, not committed)
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const network = process.argv.includes("--network") ? process.argv[process.argv.indexOf("--network") + 1] : "testnet";
const local = network === "local";
const prefix = local ? "local-" : "";

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const deployment = (name) => json(resolve(root, "deployments", `${prefix}${name}.json`));
const optional = (path) => (existsSync(path) ? json(path) : undefined);

const hub = deployment("lasna").hub;
// The hub's owner functions and reads run from this module (v5 on); older deployments had none.
const hubModule = deployment("lasna").module;
const leg = (chainId) => {
  const d = deployment(String(chainId));
  const resolver = optional(resolve(root, "deployments", `${prefix}resolver-${chainId}.json`))?.resolver;
  return { chainId, spoke: d.spoke, usdc: d.token, callbackProxy: d.callbackProxy, resolver };
};

const results = resolve(root, "harness", "results");
const files = existsSync(results) ? readdirSync(results) : [];

function csv(file) {
  const [head, ...lines] = readFileSync(resolve(results, file), "utf8").trim().split("\n");
  const keys = head.split(",");
  return lines.filter(Boolean).map((line) => Object.fromEntries(line.split(",").map((v, i) => [keys[i], v])));
}

// Timed transfers: instant-path orders that were delivered, oldest first.
const timed = files
  .filter((f) => f.startsWith(`latency-${network}-`) && f.endsWith(".csv"))
  .sort()
  .flatMap(csv)
  .filter((r) => r.outcome === "delivered" && r.instant === "true")
  .map((r) => ({
    orderId: r.orderId,
    direction: r.direction, // "base->uni" | "uni->base"
    amount: Number(r.amount),
    seconds: Number(r.chainLoopS), // origin block -> destination block, by block timestamps
    openTx: r.openTx,
    hubTx: r.lasnaTx || undefined,
    payTx: r.deliverTx,
    openTs: Number(r.openTs),
    seenMs: Number(r.afterInclusionMs), // origin receipt -> payout seen from one machine
  }));

const sorted = timed.map((t) => t.seconds).sort((a, b) => a - b);
const stats = {
  count: timed.length,
  fastest: sorted[0] ?? null,
  median: sorted.length ? sorted[Math.ceil(sorted.length / 2) - 1] : null,
  slowest: sorted[sorted.length - 1] ?? null,
  date: timed.length ? new Date(Math.max(...timed.map((t) => t.openTs)) * 1000).toISOString().slice(0, 10) : null,
};

// Recorded flows: every step with its chain, transaction and seconds since the first step.
const pathsFile = optional(resolve(results, `paths-${network}.json`));
const flows = (pathsFile?.hub === hub ? pathsFile.paths : [])
  .filter((p) => p.entries?.length)
  .map((p) => {
    // Seconds count from the first transaction on Base or Unichain. Lasna's clock runs up to a
    // second apart from theirs (a reaction can carry an earlier timestamp than the event it
    // reacted to), so its steps are ordered a second later, an L2 event first on a tie: each step
    // then follows what caused it. The app shows no seconds for Lasna steps.
    const l2 = p.entries.filter((e) => e.chain !== "lasna");
    const t0 = Math.min(...(l2.length ? l2 : p.entries).map((e) => e.ts));
    const key = (e) => e.ts + (e.chain === "lasna" ? 1 : 0);
    const ordered = p.entries
      .map((e, i) => ({ e, i }))
      .sort((a, b) => key(a.e) - key(b.e) || Number(a.e.chain === "lasna") - Number(b.e.chain === "lasna") || a.i - b.i)
      .map(({ e }) => e);
    return {
      id: p.id,
      title: p.title,
      orderId: p.orderId,
      amount: p.amount,
      ...(p.measured ? { measured: p.measured } : {}),
      steps: ordered.map((e) => ({ chain: e.chain, label: e.label, tx: e.tx, t: Math.max(0, e.ts - t0) })),
    };
  });

// Across, read from Ethereum mainnet by `npm run across` in the harness: the comparison for solvers.
const acrossFile = optional(resolve(results, "across-mainnet.json"));
const across = acrossFile
  ? {
      hubPool: acrossFile.hubPool,
      livenessSeconds: acrossFile.livenessSeconds,
      proposals: acrossFile.proposals,
      hours: acrossFile.window.hours,
      intervalSeconds: acrossFile.proposalIntervalSeconds.median,
      repaidAfterSeconds: acrossFile.repaymentSeconds,
    }
  : null;

const requotesFile = optional(resolve(results, `requotes-${network}.json`));
const fees = (requotesFile?.hub === hub ? requotesFile.requotes : []).map((r) => r.feeBps);
const requotes = { count: fees.length, minBps: fees.length ? Math.min(...fees) : null, maxBps: fees.length ? Math.max(...fees) : null };

// Rescue: its contracts (deployments/rescue-*.json), our demo plan and every recorded rescue
// (harness/results/rescue-<network>.json). LLTV stays a string: it does not fit a JS number exactly.
const rescueLasna = optional(resolve(root, "deployments", `${prefix}rescue-lasna.json`));
const rescueBase = optional(resolve(root, "deployments", `${prefix}rescue-84532.json`));
const rescueFile = optional(resolve(results, `rescue-${network}.json`));
const rescue =
  rescueLasna && rescueBase
    ? {
        guard: rescueLasna.guard,
        receiver: rescueBase.receiver,
        morpho: rescueBase.morpho,
        marketId: rescueBase.marketId,
        market: {
          loanToken: leg(84532).usdc,
          collateralToken: rescueBase.weth,
          oracle: rescueBase.oracle,
          irm: rescueBase.irm,
          lltv: BigInt(rescueBase.lltv).toString(),
        },
        feed: rescueBase.feed,
        aggregator: rescueBase.aggregator,
        demo: rescueFile
          ? {
              borrower: rescueFile.loan.borrower,
              standingId: rescueFile.reserve.standingId,
              reserve: Number(rescueFile.reserve.amount),
              triggerBps: rescueFile.loan.triggerBps,
              targetBps: rescueFile.loan.targetBps,
            }
          : null,
        // The benchmark: live rescues in a row, timed in Base blocks.
        benchmark: (() => {
          const b = optional(resolve(results, `benchmark-rescue-${network}.json`));
          return b ? { count: b.summary.count, median: b.summary.medianSeconds, fastest: b.summary.fastestSeconds, slowest: b.summary.slowestSeconds } : null;
        })(),
        rescues: (rescueFile?.rescues ?? []).map((r) => ({
          seconds: r.seconds,
          // Base blocks (200 ms each) from the event to the repayment, the finer figure.
          blockSeconds: r.blockSeconds ?? null,
          repaid: Number(r.repaidUsdc),
          trigger: { tx: r.trigger.tx, what: r.trigger.what },
          release: r.release.tx,
          payout: r.payout.tx,
          settled: r.settled?.tx ?? null,
          // The loan's health just before the event, just after it, and once repaid, read from
          // Morpho and its oracle at those blocks.
          health: r.healthBefore !== undefined ? { before: r.healthBefore, after: r.healthAfter, restored: r.healthRestored } : null,
        })),
      }
    : null;

// The runs that stretch the rail: an event on a third chain, and one payment setting off the next.
function reachOf(runs) {
  const three = [...runs].reverse().find((r) => r.mode === "three");
  const chain = [...runs].reverse().find((r) => r.mode === "chain");
  const leg = (s) => ({ opened: s.opened, release: s.release, paid: s.paid, seconds: s.seconds });
  return {
    three: three
      ? { amount: Number(three.amount) / 1e6, opened: three.opened, event: three.event, decided: three.decided, paid: three.outcomeTx, seconds: three.seconds }
      : null,
    chain: chain
      ? { amount: Number(chain.amount) / 1e6, event: chain.event, first: leg(chain.first), second: leg(chain.second), seconds: chain.seconds }
      : null,
  };
}

// Conditions anyone can name (deployments/conditions-lasna.json) and EventTrigger's recorded runs
// (harness/results/event-trigger-<network>.json).
const conditionsFile = optional(resolve(root, "deployments", `${prefix}conditions-lasna.json`));
const triggerFile = optional(resolve(results, `event-trigger-${network}.json`));
const conditions = conditionsFile
  ? {
      eventTrigger: conditionsFile.eventTrigger,
      scheduledPayout: conditionsFile.scheduledPayout,
      market: optional(resolve(root, "deployments", `${prefix}demo-84532.json`))?.market ?? null,
      // The latest timed Uniswap run: a trade took ETH under the line and the payment arrived as ETH.
      uniswapRun: (() => {
        const r = [...(triggerFile?.runs ?? [])].reverse().find((x) => x.mode === "uniswap" && x.arrivedAs === "ETH" && x.baseBlocks != null);
        return r ? { amount: Number(r.amount) / 1e6, line: r.line, ethOut: r.ethOut, trade: r.event.tx, decided: r.decided.tx, paid: r.outcomeTx.tx, baseBlocks: r.baseBlocks } : null;
      })(),
      triggerRuns: (triggerFile?.runs ?? []).filter((r) => r.mode === "market" || r.mode === "price").map((r) => ({
        mode: r.mode,
        outcome: r.outcome ?? null,
        line: r.line ?? null,
        direction: r.direction ?? (r.mode === "price" ? "above" : null),
        observed: r.observed ?? null,
        amount: Number(r.amount) / 1e6,
        opened: r.opened.tx,
        event: r.event.tx,
        decided: r.decided.tx,
        outcomeTx: r.outcomeTx.tx,
        outcomeChain: r.outcomeTx.chain,
        baseBlocks: r.baseBlocks ?? null,
        seconds: r.seconds ?? null,
      })),
      reach: reachOf(triggerFile?.runs ?? []),
      // Our Uniswap v4 pool on Base Sepolia and the receiver that swaps a payout on arrival.
      uniswap: (() => {
        const u = optional(resolve(root, "deployments", `${prefix}uniswap-84532.json`));
        return u?.poolKey ? { poolManager: u.poolManager, swapOnArrival: u.swapOnArrival, poolKey: u.poolKey, poolId: u.poolId } : null;
      })(),
    }
  : null;

// No generation time: the file must come out identical from the same evidence, so CI can check it is current.
const out = {
  network,
  contracts: { hub, ...(hubModule ? { hubModule } : {}), base: leg(84532), uni: leg(1301) },
  timed,
  stats,
  flows,
  requotes,
  across,
  rescue,
  conditions,
};

if (local) {
  // The local devnet: point `next dev` at it, signing with anvil's first well-known key (public,
  // never holds real funds). `.env.development.local` is read by `next dev` only, never by a build.
  // The replays keep showing the recorded testnet transfers.
  const target = resolve(here, "..", ".env.development.local");
  writeFileSync(
    target,
    [
      "NEXT_PUBLIC_NETWORK=local",
      `NEXT_PUBLIC_HUB=${hub}`,
      `NEXT_PUBLIC_BASE_SPOKE=${out.contracts.base.spoke}`,
      `NEXT_PUBLIC_UNI_SPOKE=${out.contracts.uni.spoke}`,
      `NEXT_PUBLIC_BASE_USDC=${out.contracts.base.usdc}`,
      `NEXT_PUBLIC_UNI_USDC=${out.contracts.uni.usdc}`,
      "NEXT_PUBLIC_DEV_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      "",
    ].join("\n"),
  );
  console.log(`wrote ${target}: remove it to point the app back at testnet`);
} else {
  const target = resolve(here, "..", "src", "data", "recorded.json");
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
  console.log(`wrote ${target}: ${timed.length} timed transfers, ${flows.length} flows, ${requotes.count} fee changes`);
}
