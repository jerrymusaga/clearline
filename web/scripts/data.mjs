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
    const t0 = Math.min(...p.entries.map((e) => e.ts));
    return {
      id: p.id,
      title: p.title,
      orderId: p.orderId,
      amount: p.amount,
      steps: p.entries.map((e) => ({ chain: e.chain, label: e.label, tx: e.tx, t: e.ts - t0 })),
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

// No generation time: the file must come out identical from the same evidence, so CI can check it is current.
const out = {
  network,
  contracts: { hub, base: leg(84532), uni: leg(1301) },
  timed,
  stats,
  flows,
  requotes,
  across,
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
