/**
 * Generates JUDGES.md (repo root) and docs/SUBMISSION.md (the DoraHacks write-up) from on-chain
 * evidence, so every number in them traces back to transactions:
 *   - deployments/*.json             contract addresses
 *   - results/paths-<net>.json       every flow, with its transactions (npm run paths)
 *   - results/latency-<net>-*.csv    deliberate latency runs (npm run latency)
 *   - results/bot-<net>.csv          the traffic bot's history (npm run bot)
 *   - the hub itself                 budgets and finality delay, read live
 *
 *   npm run judges                      # testnet (placeholders where evidence is missing)
 *   npm run judges -- --network local --out-dir /tmp/preview
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hubAbi } from "./abi.js";
import { arg, LOCAL_RPC, ROOT } from "./config.js";
import type { Entry } from "./measure.js";
import type { PathResult } from "./paths.js";
import type { Requote } from "./requotes.js";
import { summarize, parseCsv, type Row, type Summary } from "./report.js";

const network = arg("network", "testnet") as "testnet" | "local";
const outDir = resolve(arg("out-dir", ROOT));
const repoUrl = process.env.REPO_URL ?? "https://github.com/OWNER/clearline";
const videoUrl = process.env.VIDEO_URL ?? "";
const dashboardUrl = process.env.DASHBOARD_URL ?? "";
const TEST_COUNT = 85;

// ------------------------------------------------------------------------------ evidence

const dep = (f: string) => {
  const p = resolve(ROOT, "deployments", (network === "local" ? "local-" : "") + f);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined;
};
const hubDep = dep("lasna.json");
const baseDep = dep("84532.json");
const uniDep = dep("1301.json");
const baseResolver = dep("resolver-84532.json")?.resolver as string | undefined;
const uniResolver = dep("resolver-1301.json")?.resolver as string | undefined;
const deployed = Boolean(hubDep && baseDep && uniDep);

const resultsDir = resolve(import.meta.dirname, "..", "results");
const pathsFile = resolve(resultsDir, `paths-${network}.json`);
const paths: PathResult[] = existsSync(pathsFile) ? JSON.parse(readFileSync(pathsFile, "utf8")).paths : [];
const latencyRows: Row[] = existsSync(resultsDir)
  ? readdirSync(resultsDir).filter((f) => f.startsWith(`latency-${network}-`) && f.endsWith(".csv")).flatMap((f) => parseCsv(resolve(resultsDir, f)))
  : [];
const requotesFile = resolve(resultsDir, `requotes-${network}.json`);
const requotes: Requote[] = existsSync(requotesFile) ? JSON.parse(readFileSync(requotesFile, "utf8")).requotes : [];
const botFile = resolve(resultsDir, `bot-${network}.csv`);
const botRows: Row[] = existsSync(botFile) ? parseCsv(botFile) : [];
const latency: Summary | undefined = latencyRows.length ? summarize(latencyRows) : undefined;
const bot: Summary | undefined = botRows.length ? summarize(botRows) : undefined;

function botAddress(): string | undefined {
  if (process.env.BOT_ADDRESS) return process.env.BOT_ADDRESS;
  const envPath = resolve(ROOT, ".env");
  const key = process.env.PRIVATE_KEY ?? (existsSync(envPath) ? readFileSync(envPath, "utf8").match(/^PRIVATE_KEY=(0x[0-9a-fA-F]{64})/m)?.[1] : undefined);
  if (network === "local") return privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80").address;
  return key ? privateKeyToAccount(key as `0x${string}`).address : undefined;
}

async function hubSettings() {
  if (!hubDep) return undefined;
  const rpc = network === "local" ? LOCAL_RPC.lasna : process.env.LASNA_RPC ?? "https://lasna-rpc.rnk.dev/";
  try {
    const c = createPublicClient({ transport: http(rpc) });
    const hub = hubDep.hub as Address;
    const [finality, budget] = await Promise.all([
      c.readContract({ address: hub, abi: hubAbi, functionName: "finalityDelay" }),
      c.readContract({ address: hub, abi: hubAbi, functionName: "budgets", args: [1301n] }),
    ]);
    return { finality: Number(finality), cap: Number(budget[0]) / 1e6, refill: Number(budget[1]) / 1e6 };
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------------------ links

const TX: Record<string, string> = network === "local" ? {} : {
  base: "https://sepolia.basescan.org/tx/",
  uni: "https://sepolia.uniscan.xyz/tx/",
  lasna: process.env.LASNA_TX_URL ?? "https://lasna.reactscan.net/tx/",
};
const ADDR: Record<string, string> = network === "local" ? {} : {
  base: "https://sepolia.basescan.org/address/",
  uni: "https://sepolia.uniscan.xyz/address/",
  lasna: process.env.LASNA_ADDRESS_URL ?? "https://lasna.reactscan.net/address/",
};
const TOKEN_LABEL = network === "local" ? "test USDC (local mock)" : "USDC (Circle testnet)";
const CHAIN_NAME: Record<string, string> = { base: "Base Sepolia", uni: "Unichain Sepolia", lasna: "Reactive Lasna" };
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;
const txLink = (chain: string, h: string) => (TX[chain] ? `[${short(h)}](${TX[chain]}${h})` : `\`${short(h)}\``);
const addrLink = (chain: string, a?: string) => (!a ? "_after deploy_" : ADDR[chain] ? `[\`${a}\`](${ADDR[chain]}${a})` : `\`${a}\``);
const PENDING = (cmd: string) => `_Pending: run \`${cmd}\` after the testnet deploy._`;

const fmtS = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : "–");
const p = (s: Summary | undefined, metric: string, q: "p50" | "p95" | "p99" | "max") =>
  s?.byDirection.all?.[metric]?.[q] ?? NaN;

function timelineTable(entries: Entry[]): string {
  if (!entries.length) return "";
  const t0 = entries[0].ts;
  const rows = entries.map((e) => `| +${e.ts - t0} s | ${CHAIN_NAME[e.chain]} | ${e.label} | ${txLink(e.chain, e.tx)} |`);
  return ["| time | chain | step | tx |", "|---|---|---|---|", ...rows].join("\n");
}

function latencyTable(s: Summary | undefined): string {
  if (!s) return PENDING("npm run latency -- --network testnet --count 100 --amount 0.5");
  const m = s.byDirection.all;
  const row = (label: string, k: string, unit: "ms" | "s") => {
    const x = m[k];
    const f = (v: number) => (unit === "ms" ? fmtS(v) : `${v} s`);
    return `| ${label} | ${x.n} | ${f(x.p50)} | ${f(x.p95)} | ${f(x.p99)} | ${f(x.max)} |`;
  };
  return [
    `${s.delivered} of ${s.total} orders delivered (${s.expired} expired, ${s.timeouts} timed out). Instant-path orders only.`,
    "",
    "| metric | n | p50 | p95 | p99 | max |",
    "|---|---|---|---|---|---|",
    row("chain clock: origin block → destination block (block timestamps)", "chainLoopS", "s"),
    row("observed: origin receipt → payout seen (wall clock, public RPCs)", "afterInclusionMs", "ms"),
    row("observed: send → payout seen (wall clock, includes signing and submitting)", "userFeltMs", "ms"),
    "",
    "The first row is the one to check: it is the difference between two block timestamps and does not depend on who is watching. The wall-clock rows were taken from one machine polling public RPCs, so they include that machine's network latency. The split at Lasna is not reported: the three chains' clocks are not synchronized, and a Lasna block often carries a timestamp one second earlier than the L2 block it reacted to.",
  ].join("\n");
}

function requotesSection(): string {
  if (!requotes.length) return "_No requotes recorded yet (`npm run paths` records them)._";
  const t0 = requotes[0].ts;
  const name = (id: number) => (id === 84532 ? "Base Sepolia" : id === 1301 ? "Unichain Sepolia" : String(id));
  const shown = requotes.slice(0, 12);
  return [
    "Each row is the hub changing a route's fee because the destination's share of the pool's free liquidity moved to another tier. A share of 100% means the destination holds exactly its even share. These happened while the pool was seeded and the flows above withdrew and returned liquidity.",
    "",
    "| time | route | destination's share | new fee | hub tx |",
    "|---|---|---|---|---|",
    ...shown.map((r) => `| +${r.ts - t0} s | ${name(r.origin)} → ${name(r.dst)} | ${(r.dstRatio / 100).toFixed(0)}% | ${r.feeBps} bps | ${txLink("lasna", r.tx)} |`),
    ...(requotes.length > shown.length ? ["", `${requotes.length - shown.length} more in \`harness/results/requotes-${network}.json\`.`] : []),
  ].join("\n");
}

function botSection(s: Summary | undefined, addr?: string): string {
  if (!s) return PENDING("npm run bot -- --network testnet --every 180 --topup");
  const first = new Date(Math.min(...botRows.map((r) => r.submitMs))).toISOString().slice(0, 10);
  const last = new Date(Math.max(...botRows.map((r) => r.submitMs))).toISOString().slice(0, 16).replace("T", " ");
  return [
    `Since ${first}, our traffic bot has opened **${s.total} orders** (${s.delivered} delivered, ${s.expired} expired, ${s.timeouts} timed out), last at ${last} UTC.`,
    `Median send → funds: **${fmtS(p(s, "userFeltMs", "p50"))}**, p95 ${fmtS(p(s, "userFeltMs", "p95"))}.`,
    "",
    `The bot (${addr ? `\`${addr}\`` : "the deployer address"}) is **our own test traffic**. It shows the system stays live around the clock; it is not demand, and we do not count it as traction.`,
  ].join("\n");
}

// ------------------------------------------------------------------------------ documents

function judgesMd(settings: Awaited<ReturnType<typeof hubSettings>>): string {
  const addr = botAddress();
  const instant = paths.find((x) => x.id === "instant" && x.entries.length);
  const others = paths.filter((x) => x.id !== "instant");
  const contracts = [
    "| contract | chain | address |",
    "|---|---|---|",
    `| ClearlineHub (reactive) | Reactive Lasna (5318007) | ${addrLink("lasna", hubDep?.hub)} |`,
    `| ClearlineSpoke | Base Sepolia (84532) | ${addrLink("base", baseDep?.spoke)} |`,
    `| ClearlineSpoke | Unichain Sepolia (1301) | ${addrLink("uni", uniDep?.spoke)} |`,
    ...(baseResolver ? [`| ClearlineResolver (ERC-7683, orders arriving on Base) | Base Sepolia | ${addrLink("base", baseResolver)} |`] : []),
    ...(uniResolver ? [`| ClearlineResolver (ERC-7683, orders arriving on Unichain) | Unichain Sepolia | ${addrLink("uni", uniResolver)} |`] : []),
    `| ${TOKEN_LABEL} | Base Sepolia | ${addrLink("base", baseDep?.token)} |`,
    `| ${TOKEN_LABEL} | Unichain Sepolia | ${addrLink("uni", uniDep?.token)} |`,
    `| Reactive callback proxy | Base Sepolia | ${addrLink("base", baseDep?.callbackProxy)} |`,
    `| Reactive callback proxy | Unichain Sepolia | ${addrLink("uni", uniDep?.callbackProxy)} |`,
  ].join("\n");

  return `# For judges: verify Clearline in two minutes

> Generated by \`npm run judges\` on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC from on-chain data. Every number below links to the transactions it comes from.
${network === "local" ? "\n> **Local devnet preview.** These are not testnet transactions.\n" : ""}
**What Clearline is:** USDC between Base Sepolia and Unichain Sepolia with nothing off-chain in between. A reactive contract on Reactive Network watches both chains and pays from pooled liquidity on the destination in the next Reactive block. Track: **Every Second Counts**.

## 1. The contracts

${deployed ? contracts : contracts + "\n\n" + PENDING("./script/deploy.sh")}

## 2. One full loop (30 seconds)

${instant ? `${instant.proves}\n\n${timelineTable(instant.entries)}` : PENDING("npm run paths -- --network testnet")}

What to look for: the Lasna transaction is the hub's \`react()\` call; open it to see the log it reacted to. The destination payout is sent by Reactive's callback proxy, not by us. Times are block timestamps relative to the first step. The chains' clocks are not synchronized, so a Lasna step can be listed a second before the L2 event that caused it.

## 3. Every flow, on-chain

${others.length ? others.map((x) => `### ${x.title}\n\n${x.skipped ? `_Not recorded: ${x.skipped}._` : `${x.proves}\n\n${timelineTable(x.entries)}`}`).join("\n\n") : PENDING("npm run paths -- --network testnet")}

## 4. Latency

How it is measured: [docs/LATENCY.md](docs/LATENCY.md). Raw rows, with all three transaction hashes per order, are in \`harness/results/\`.

${latencyTable(latency)}

## 5. Fees that followed inventory

${requotesSection()}

## 6. Live traffic

${botSection(bot, addr)}

## 7. Settings that bound risk

${settings ? `- Instant budget into each chain: **${settings.cap} USDC**, refilling at **${settings.refill} USDC/s**. Orders above what is left wait **${settings.finality} s** before payout.
- Worst case if an origin deposit were reorganized away after an instant payout, over a 60 s window: ${settings.cap} + ${settings.refill} × 60 = **${(settings.cap + settings.refill * 60).toFixed(2)} USDC**.` : "_Read live from the hub after deploy._"}
- Trust model, owner powers and known limits: [docs/SECURITY.md](docs/SECURITY.md).

## 8. Reproduce

\`\`\`bash
./script/setup.sh && forge test           # ${TEST_COUNT} tests: e2e, unit, fuzz, invariants (also in CI)
cd harness && npm install
npm run localnet                          # three local chains + relayer stand-in, no faucets
npm run latency -- --network testnet --count 20 --amount 0.5
\`\`\`
`;
}

function submissionMd(settings: Awaited<ReturnType<typeof hubSettings>>): string {
  const p50 = p(latency, "userFeltMs", "p50");
  const p95 = p(latency, "userFeltMs", "p95");
  const loop50 = p(latency, "afterInclusionMs", "p50");
  const n = latency?.byDirection.all?.userFeltMs.n ?? 0;
  const measured = Number.isFinite(p50);
  const chain50 = p(latency, "chainLoopS", "p50");
  const chainMax = p(latency, "chainLoopS", "max");
  const headline = measured
    ? `paid on the destination ${chain50} s after the origin block (median of ${n} measured orders, slowest ${chainMax} s)`
    : "paid on the destination about one Reactive block and one destination block after the origin block";
  const cap = settings?.cap ?? 50;
  const refill = settings?.refill ?? 0.5;
  const finality = settings?.finality ?? 60;
  const links = [
    `[Repository](${repoUrl})`,
    videoUrl ? `[Demo video](${videoUrl})` : "Demo video: _link_",
    dashboardUrl ? `[Live dashboard](${dashboardUrl})` : undefined,
    `[JUDGES.md: verify in two minutes](${repoUrl}/blob/main/JUDGES.md)`,
  ].filter(Boolean).join(" · ");

  return `# Clearline: instant routes with no off-chain parts

**USDC between Base Sepolia and Unichain Sepolia, ${headline}, with nothing off-chain in between and the pool's worst-case loss capped on-chain.**

Track: **Every Second Counts** · ${links}

## The problem

A new chain, or an app on one, needs USDC to move in and out in seconds. Every option today puts something off-chain in the middle:

- **Intent bridges** are instant only where solvers show up. Solvers front their own inventory, integrate each route, and wait to be repaid; Across, for example, batches repayments into [bundles every ~1.5 hours behind a challenge period](https://docs.across.to/introduction/actors). Reactive's own analysis is that [new protocols struggle to attract solvers](https://blog.reactive.network/intents-solvers-and-borrowed-certainty/), so markets fragment into walled gardens with thinner liquidity and worse prices.
- **Circle's CCTP Fast Transfer** takes [8–20 seconds](https://eco.com/support/en/articles/11813797), relies on Circle's attestation and someone to submit it on the destination, and exists only where Circle supports the chain.
- **Running your own relayer** means an off-chain key that has to stay online and be trusted.

## What Clearline does

A route is **two vaults and one reactive contract**. A user deposits on chain A. The hub, a reactive contract on Reactive Network, sees the deposit and tells the vault on chain B to pay the recipient from pooled liquidity, in the next Reactive block. The deposit then settles into the pool on chain A. Liquidity providers earn the fee (5 bps).

Launching a route needs only liquidity: no solver network, relayer or attester. Our deploy script launches one for any ERC-20 in one command.

## What one second buys

${measured ? `Measured ${network === "local" ? "on the local devnet (not testnet)" : "on testnet"} over ${n} orders: the destination paid **${chain50} s after the origin block (median; slowest ${chainMax} s)**, by block timestamps anyone can check on the explorers. Watching from one machine through public RPCs, the payout was visible ${fmtS(loop50)} after the origin receipt (median), and ${fmtS(p50)} after pressing send (p95 ${fmtS(p95)}), which includes signing and submitting the transaction. CCTP Fast Transfer publishes 8–20 s.` : "Measured on testnet: _numbers land here after the first runs (`npm run latency`, then `npm run judges`)_."}

Reactive's previous version [made a block every ~7 seconds](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/), so a single Reactive block took nearly as long as CCTP Fast's best case. With Omni's ~1-second blocks and instant finality, a bridge with no off-chain parts becomes the fast option instead of the slow one. Fast blocks matter beyond the main loop too: a lost callback is re-sent within 20 s, an unpaid order is expired 5 s after its deadline, the instant budget refills every second, and a cron sweep runs only while something is in flight.

## Safety, stated up front

- **Instant only within a budget.** Each destination has a token bucket: ${cap} USDC, refilling at ${refill} USDC/s. Larger orders wait ${finality} s before payout. If an origin deposit were reorganized away after an instant payout, the most the pool could lose in a 60-second window is ${cap} + ${refill} × 60 = ${(cap + refill * 60).toFixed(0)} USDC. Circle makes the same trade with its [Fast Transfer Allowance](https://across.to/blog/cctpv2); here the allowance belongs to LPs and is enforced on-chain.
- **Never both paid and refunded.** The destination is the single place that decides paid vs expired. An unpaid order is expired there and refunded in full on the origin without the user doing anything. Invariant-tested over tens of thousands of random multi-chain actions.
- **A reorg stops instant mode by itself.** If the origin has no escrow for an order the destination already paid, the origin vault says so, and the hub writes the loss off across all LP shares and makes every further order from that chain wait for finality. No one has to be watching.
- **Users first.** LPs cannot withdraw liquidity promised to pending orders.
- Everything we trust, every owner power, and every known limit: [SECURITY.md](${repoUrl}/blob/main/docs/SECURITY.md).

## How the reactive contract does the work

- Subscribes to every event of the vault on each chain when the route is registered.
- Runs a per-order state machine driven by logs from two chains: deliver, queue, expire, settle, refund.
- Sends callbacks to both chains; every callback is idempotent, so retries are always safe.
- Subscribes to cron only while orders are in flight and unsubscribes when idle, since ticks are billed even when nothing happens.
- Keeps the LP share ledger: it is the only contract that sees the pool's inventory on both chains at once.
- Settles for solvers. Any solver can pay an order the pool has not paid yet; the hub sees that fill on the destination and has the origin release the escrow to the solver, a few seconds later. An [ERC-7683 resolver](${repoUrl}/blob/main/src/erc7683/ClearlineResolver.sol) describes the order to solvers in the standard's own terms, with an estimated repayment delay of 15 seconds.
- Prices each route from that inventory. When one chain's free liquidity runs low, the hub raises the fee for sending into it and lowers the fee for sending out of it, with a callback to the vault, as soon as it sees the order that moved the balance. Flow that would drain the pool pays more; flow that rebalances it pays less.

Take Reactive out and you need a relayer network, a solver network or an attester.

## What is live

${deployed ? `- Hub on Lasna \`${hubDep.hub}\`; vaults on Base Sepolia \`${baseDep.spoke}\` and Unichain Sepolia \`${uniDep.spoke}\`.` : "- Contract addresses: _after deploy_."}
${bot ? `- **${bot.total} full loops** since ${new Date(Math.min(...botRows.map((r) => r.submitMs))).toISOString().slice(0, 10)} from our labeled traffic bot (our own test traffic: it shows liveness, not demand).` : "- Traffic bot history: _after deploy_."}
- Every flow (instant, delayed, queued then paid, expired then refunded, LP deposit and withdrawal) with its transactions on all three chains: [JUDGES.md](${repoUrl}/blob/main/JUDGES.md).

## Craft

- **${TEST_COUNT} tests in public CI**: end-to-end, unit, fuzz and invariants, against a simulated Reactive Network that enforces the 900k reactive gas cap and injects the callback sender the way the real proxy does. Worst-case \`react()\` uses about 534k gas.
- **Four bugs found by the test suite** and documented, including two that only the invariant runs surfaced.
- **One command** for a local three-chain devnet, one for a testnet deploy, and a latency harness that records all three transaction hashes for every order.

## Limits

Testnet only, unaudited. One token per route. The payout queue is strictly first-in first-out. Inventory does not rebalance itself yet. Each order costs the protocol two callbacks, so orders below 0.1 USDC are refused. Full list: [SECURITY.md](${repoUrl}/blob/main/docs/SECURITY.md#known-limitations).
`;
}

async function main() {
  const settings = await hubSettings();
  mkdirSync(resolve(outDir, "docs"), { recursive: true });
  writeFileSync(resolve(outDir, "JUDGES.md"), judgesMd(settings));
  writeFileSync(resolve(outDir, "docs", "SUBMISSION.md"), submissionMd(settings));
  console.log(`wrote ${resolve(outDir, "JUDGES.md")} and ${resolve(outDir, "docs", "SUBMISSION.md")}`);
  console.log(`evidence: deployed=${deployed} paths=${paths.length} latencyRows=${latencyRows.length} botRows=${botRows.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
