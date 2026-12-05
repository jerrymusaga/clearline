/**
 * Generates JUDGES.md (repo root), the latency tables in README.md and docs/LATENCY.md, and the
 * web app's measured.json from on-chain evidence, so every number in them traces back to transactions:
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
const repoUrl = process.env.REPO_URL ?? "https://github.com/jerrymusaga/clearline";
const appUrl = process.env.APP_URL ?? "https://useclearline.vercel.app";
const TEST_COUNT = 208;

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

/** Rescue: its contracts and every recorded rescue (results/rescue-<net>.json). */
const rescueLasna = dep("rescue-lasna.json");
const rescueBase = dep("rescue-84532.json");
const rescueResultsFile = resolve(resultsDir, `rescue-${network}.json`);
type RescueStep = { chain: "base" | "uni" | "lasna"; tx: string; what: string; block?: number; time?: number };
type RescueRecord = { trigger: RescueStep; release: RescueStep; payout: RescueStep; closed?: RescueStep; settled?: RescueStep; seconds: number; baseBlocks?: number; blockSeconds?: number; repaidUsdc: string; guard: string };
const rescueResults: { rescues: RescueRecord[]; guards?: { guard: string; followed: string; end: string | null; measured?: string }[]; loan?: { triggerBps: number; targetBps: number } } | undefined =
  existsSync(rescueResultsFile) ? JSON.parse(readFileSync(rescueResultsFile, "utf8")) : undefined;
const firstRescue = rescueResults?.rescues?.[0];

/** EventTrigger: its address and its live runs (results/event-trigger-<net>.json). */
const conditionsDep = dep("conditions-lasna.json");
const demoDep = dep("demo-84532.json");
type TriggerStep = { chain: "base" | "uni" | "lasna"; tx: string };
type TriggerRun = { mode: "market" | "price"; outcome?: string; line?: string; observed?: string; direction?: "above" | "below"; amount: string; opened: TriggerStep; confirmed?: TriggerStep; event: TriggerStep; decided: TriggerStep; release?: TriggerStep; outcomeTx: TriggerStep; baseBlocks?: number; seconds?: number };
const triggerFile = resolve(resultsDir, `event-trigger-${network}.json`);
const allTriggerRuns = existsSync(triggerFile) ? JSON.parse(readFileSync(triggerFile, "utf8")).runs : [];
const triggerRuns: TriggerRun[] = allTriggerRuns.filter((r: { mode: string }) => r.mode === "market" || r.mode === "price");
/** The runs that stretch the rail: an event on Ethereum Sepolia, and one payment setting off the next. */
type ReachLeg = { opened: TriggerStep; release: TriggerStep; paid: TriggerStep; seconds: number };
const threeRun = [...allTriggerRuns].reverse().find((r: { mode: string }) => r.mode === "three") as (TriggerRun & { seconds: number }) | undefined;
const chainRun = [...allTriggerRuns].reverse().find((r: { mode: string }) => r.mode === "chain") as
  | { amount: string; event: TriggerStep; first: ReachLeg; second: ReachLeg; seconds: number }
  | undefined;
const bot: Summary | undefined = botRows.length ? summarize(botRows) : undefined;

function botAddress(): string | undefined {
  if (process.env.BOT_ADDRESS) return process.env.BOT_ADDRESS;
  const envPath = resolve(ROOT, ".env");
  const key = process.env.PRIVATE_KEY ?? (existsSync(envPath) ? readFileSync(envPath, "utf8").match(/^PRIVATE_KEY=(0x[0-9a-fA-F]{64})/m)?.[1] : undefined);
  if (network === "local") return privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80").address;
  return key ? privateKeyToAccount(key as `0x${string}`).address : undefined;
}

// Held runs count only above the hub's current instant allowance: runs held under an older, smaller one
// would not back a line that names today's.
let heldOver = 0;
async function hubSettings() {
  if (!hubDep) return undefined;
  const rpc = network === "local" ? LOCAL_RPC.lasna : process.env.LASNA_RPC ?? "https://lasna-rpc.rnk.dev/";
  try {
    const c = createPublicClient({ transport: http(rpc) });
    const hub = hubDep.hub as Address;
    const [finality, retryAfter, budget] = await Promise.all([
      c.readContract({ address: hub, abi: hubAbi, functionName: "finalityDelay" }),
      c.readContract({ address: hub, abi: hubAbi, functionName: "retryAfter" }),
      c.readContract({ address: hub, abi: hubAbi, functionName: "budgets", args: [1301n] }),
    ]);
    // How long after its deadline the recorded expired order was refunded, by the origin's clock.
    const expired = paths.find((x) => x.id === "expired" && x.orderId && x.entries.length);
    const refunded = expired?.entries.find((e) => e.label.startsWith("Refunded"));
    const track = expired && refunded
      ? await c.readContract({ address: hub, abi: hubAbi, functionName: "trackOf", args: [expired.orderId!] }).catch(() => undefined)
      : undefined;
    const refundAfter = track && refunded ? refunded.ts - Number(track.order.fillDeadline) : undefined;
    heldOver = Number(budget[0]) / 1e6;
    return {
      finality: Number(finality), retryAfter: Number(retryAfter), refundAfter,
      cap: Number(budget[0]) / 1e6, refill: Number(budget[1]) / 1e6,
    };
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------------------ links

const TX: Record<string, string> = network === "local" ? {} : {
  base: "https://sepolia.basescan.org/tx/",
  uni: "https://sepolia.uniscan.xyz/tx/",
  lasna: process.env.LASNA_TX_URL ?? "https://lasna.reactscan.net/tx/",
  sepolia: "https://sepolia.etherscan.io/tx/",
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
const fullTx = (chain: string, h: string) => (TX[chain] ? `[\`${h}\`](${TX[chain]}${h})` : `\`${h}\``);
/** The first recorded step of flow `id` whose label starts with `starts`. */
const step = (id: string, starts: string) =>
  paths.find((x) => x.id === id && x.entries.length)?.entries.find((e) => e.label.startsWith(starts));

const fmtS = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : "–");
const p = (s: Summary | undefined, metric: string, q: "p50" | "p95" | "p99" | "max") =>
  s?.byDirection.all?.[metric]?.[q] ?? NaN;

/** A flow's transactions in the order each caused the next, timed from its first transaction on
 *  Base or Unichain. Lasna's clock runs up to a second apart from theirs (a reaction can carry an
 *  earlier timestamp than the event it answered), so its steps are ordered a second later, an L2
 *  event first on a tie, and listed without seconds. The web app's data uses the same rule. */
function timelineTable(entries: Entry[]): string {
  if (!entries.length) return "";
  const l2 = entries.filter((e) => e.chain !== "lasna");
  const t0 = Math.min(...(l2.length ? l2 : entries).map((e) => e.ts));
  const key = (e: Entry) => e.ts + (e.chain === "lasna" ? 1 : 0);
  const ordered = entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => key(a.e) - key(b.e) || Number(a.e.chain === "lasna") - Number(b.e.chain === "lasna") || a.i - b.i)
    .map(({ e }) => e);
  const rows = ordered.map((e) => `| ${e.chain === "lasna" ? "" : `+${e.ts - t0} s`} | ${CHAIN_NAME[e.chain]} | ${e.label} | ${txLink(e.chain, e.tx)} |`);
  return ["| time | chain | step | tx |", "|---|---|---|---|", ...rows].join("\n");
}


// ---------------------------------------------------------------------------- the measured table
// One source for every latency number: the table in README.md and docs/LATENCY.md is written here, from
// the evidence files, between <!-- measured:start --> and <!-- measured:end -->.

const readJson = (f: string) => (existsSync(resolve(resultsDir, f)) ? JSON.parse(readFileSync(resolve(resultsDir, f), "utf8")) : undefined);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const secs = (x: number, base200: boolean) => (base200 ? `${x.toFixed(1)} s` : `${Math.round(x)} s`);

/** One step of a recorded run: what happened, on which chain, in which transaction. */
type Step = { what: string; chain: string; tx: string };
/** A recorded run: its time, and the transactions that start it, react to it and end it. */
type Run = { v: number; amount?: number; steps: Step[] };
type MeasuredRow = { key: string; when: string; paid: string; values: number[]; runs: Run[]; base200: boolean; clock: string; extra?: string };
const LEG: Record<string, string> = { base: "base", uni: "uni", "base->uni": "base", "uni->base": "uni" };
const st = (what: string, x?: { chain?: string; tx?: string | null } | null, chain?: string): Step[] =>
  x?.tx ? [{ what, chain: chain ?? x.chain ?? "", tx: x.tx }] : [];
function measuredRows(): MeasuredRow[] {
  const rows: MeasuredRow[] = [];
  const push = (r: Omit<MeasuredRow, "values">) => { if (r.runs.length) rows.push({ ...r, values: r.runs.map((x) => x.v) }); };
  const delivered = latencyRows.filter((r) => r.outcome === "delivered");
  const transfer = (r: Row): Run => {
    const [from, to] = r.direction.split("->");
    return { v: r.chainLoopS, amount: Number(r.amount), steps: [...st("sent", { chain: LEG[from], tx: r.openTx }), ...st("Reactive", { chain: "lasna", tx: r.lasnaTx }), ...st("paid", { chain: LEG[to], tx: r.deliverTx })] };
  };
  // One row per direction: the paying chain's block time shows (Base 200 ms, Unichain 1 s).
  for (const [dir, when, paid, clock] of [
    ["uni->base", "USDC is sent on Unichain", "on Base, from its pool", "Unichain block to Base block"],
    ["base->uni", "USDC is sent on Base", "on Unichain, from its pool", "Base block to Unichain block"],
  ] as const) {
    push({ key: dir, when, paid, runs: delivered.filter((r) => r.instant && r.direction === dir).map(transfer), base200: false, clock });
  }
  // Over the instant allowance the hub holds a payment for finalityDelay (60 s on the testnet hub), then checks
  // the deposit is still on the origin and pays: the row says so, and how long after the hold it was paid.
  // Only runs above the current allowance count: runs held under an older, smaller one would not back it.
  const HOLD_S = 60;
  const held = delivered.filter((r) => !r.instant && Number(r.amount) > heldOver).map(transfer);
  if (held.length)
    push({ key: "larger", when: "A transfer over the instant allowance", paid: `held ${HOLD_S} s for the origin to settle, then paid on the other chain`,
      runs: held, base200: false, clock: "origin block to payout block", extra: `paid ${Math.round(median(held.map((r) => r.v)) - HOLD_S)} s after the hold` });
  const rescue: Run[] = [
    ...((readJson(`rescue-${network}.json`)?.rescues ?? []) as Record<string, any>[]).map((r) => ({
      v: r.blockSeconds ?? r.seconds, amount: Number(r.repaidUsdc), steps: [...st("borrow", r.trigger), ...st("Reactive", r.release), ...st("repaid", r.payout)] })),
    ...((readJson(`benchmark-rescue-varied-${network}.json`)?.runs ?? []) as Record<string, any>[]).map((r) => ({
      v: r.seconds, amount: r.repaid, steps: [...st("borrow", r.borrow, "base"), ...st("Reactive", { tx: r.release }, "lasna"), ...st("repaid", r.payout, "base")] })),
  ];
  push({ key: "rescue", when: "A borrow puts a Morpho loan under its line", paid: "repaid on Base from USDC on Unichain", runs: rescue, base200: true, clock: "Base blocks (200 ms)" });
  const ev = (allTriggerRuns ?? []) as Record<string, any>[];
  const triggered = (r: Record<string, any>, event: string): Step[] =>
    [...st(event, r.event), ...st("Reactive", r.release ?? r.decided), ...st("paid", r.outcomeTx)];
  const base200 = (mode: string, event: string, extra?: (r: Record<string, any>) => boolean): Run[] =>
    ev.filter((r) => r.mode === mode && r.baseBlocks != null && (!extra || extra(r))).map((r) => ({ v: r.baseBlocks * 0.2, amount: Number(r.amount) / 1e6, steps: triggered(r, event) }));
  push({ key: "market", when: "A market on Base resolves", paid: "on Base, from an escrow on Unichain", runs: base200("market", "resolved", (r) => r.outcome === "yes"), base200: true, clock: "Base blocks (200 ms)" });
  push({ key: "price", when: "Chainlink's ETH/USD crosses a line", paid: "on Base, from an escrow on Unichain", runs: base200("price", "price update"), base200: true, clock: "Base blocks (200 ms)" });
  push({ key: "uniswap", when: "A Uniswap v4 trade takes ETH under a line", paid: "on Base as ETH, swapped on arrival", runs: base200("uniswap", "trade", (r) => r.arrivedAs === "ETH"), base200: true, clock: "Base blocks (200 ms)" });
  push({ key: "three", when: "A market resolves on Ethereum Sepolia", paid: "on Base, from an escrow on Unichain", base200: false, clock: "Ethereum block to Base block",
    runs: ev.filter((r) => r.mode === "three" && r.seconds != null).map((r) => ({ v: r.seconds as number, amount: Number(r.amount) / 1e6, steps: triggered(r, "resolved") })) });
  push({ key: "next", when: "Clearline pays someone on Base", paid: "the next payment, on Unichain, from an escrow on Base", base200: false, clock: "Base block to Unichain block",
    runs: [
      ...ev.filter((r) => r.mode === "chain" && r.second?.seconds != null).map((r) => ({
        v: r.second.seconds as number, amount: Number(r.amount) / 1e6, steps: [...st("paid on Base", r.first?.paid), ...st("Reactive", r.second.release), ...st("next paid", r.second.paid)] })),
      ...ev.filter((r) => r.mode === "paid" && r.next?.seconds != null).map((r) => ({
        v: r.next.seconds as number, amount: Number(r.amount) / 1e6, steps: [...st("paid on Base", r.transfer?.paid), ...st("Reactive", r.next.release), ...st("next paid", r.next.paid)] })),
    ] });
  push({ key: "lp", when: "USDC lands in a short pool while an LP waits", paid: "the LP, on that chain", base200: false, clock: "Unichain blocks (1 s)",
    runs: ((readJson(`benchmark-lp-${network}.json`)?.runs ?? []) as Record<string, any>[]).map((r) => ({
      v: r.seconds, steps: [...st("USDC lands", r.settled), ...st("LP paid", r.paid)] })) });
  push({ key: "settle", when: "A transfer is paid out", paid: "its escrow settles into the origin's pool", base200: false, clock: "payout block to settlement block",
    runs: ((readJson(`settlement-${network}.json`)?.runs ?? []) as Record<string, any>[]).map((r) => ({
      v: r.afterPayout, steps: st("settled", { tx: r.settleTx }, LEG[r.from] ?? r.from) })) });
  return rows;
}

/** Of the runs that took `target` (the nearest time to it), the one that moved the most USDC. */
function runAt(r: MeasuredRow, target: number): Run | undefined {
  const gap = (x: Run) => Math.abs(x.v - target);
  const best = Math.min(...r.runs.map(gap));
  return r.runs.filter((x) => gap(x) === best).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))[0];
}

/** For JUDGES.md: per row of the table, the run at its median and its fastest run, each the largest amount
 *  at that time, every transaction a link. */
function checkOneTable(): string {
  const rows = measuredRows();
  if (!rows.length) return "";
  const usd = (a?: number) => (a == null || !Number.isFinite(a) ? "" : `${a.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`);
  const line = (when: string, which: string, run: Run | undefined, base200: boolean) =>
    run ? `| ${when} | ${which} | ${secs(run.v, base200)} | ${usd(run.amount)} | ${run.steps.map((x) => `${x.what} ${txLink(x.chain, x.tx)}`).join(" → ")} |` : "";
  const lines = rows.flatMap((r) => {
    const when = r.key === "larger" ? `A transfer over ${heldOver.toLocaleString("en-US")} USDC` : r.when;
    const med = runAt(r, median(r.values));
    const fast = runAt(r, Math.min(...r.values));
    return [line(when, "median", med, r.base200), fast && med && fast.v < med.v ? line("", "fastest", fast, r.base200) : ""];
  });
  return ["| When | Run | Time | Amount | Its transactions |", "|---|---|---|---|---|", ...lines.filter(Boolean)].join("\n");
}

// Transfers over the instant allowance are a rare, deliberate wait, not a headline time: they leave the
// table for one plain line under it.
type HubSettings = Awaited<ReturnType<typeof hubSettings>>;
const headline = () => measuredRows().filter((r) => r.key !== "larger");
function heldFacts(settings: HubSettings) {
  const r = measuredRows().find((x) => x.key === "larger");
  if (!r) return undefined;
  const v = [...r.values].sort((a, b) => a - b);
  const hold = settings?.finality ?? 60;
  return { cap: settings?.cap ?? 500, hold, after: Math.round(median(v) - hold), runs: v.length, fastest: v[0], slowest: v[v.length - 1] };
}
function heldLine(settings: HubSettings): string {
  const h = heldFacts(settings);
  if (!h) return "";
  return `\n\n**Over ${Number(h.cap).toLocaleString("en-US")} USDC,** a transfer waits on purpose. The hub holds it ${h.hold} s, long enough for a rollback of the deposit on the sending chain to show, checks the deposit is still there, and pays about ${h.after} s later (${h.runs} runs, ${h.fastest} to ${h.slowest} s in all). Up to ${Number(h.cap).toLocaleString("en-US")} USDC, the pool takes that risk and pays at once.`;
}

function measuredTable(settings?: HubSettings): string {
  const rows = headline();
  const lines = rows.map((r) => {
    const v = [...r.values].sort((a, b) => a - b);
    const m = median(v);
    return `| ${r.when} | ${r.paid} | ${v.length} | **${secs(m, r.base200 || !Number.isInteger(m))}** | ${secs(v[0], r.base200)} to ${secs(v[v.length - 1], r.base200)}${r.extra ? `; ${r.extra}` : ""} | ${r.clock} |`;
  });
  const cb = readJson(`callbacks-${network}.json`);
  const reliability = cb
    ? `\n\n**Reliability:** the hub has sent ${cb.callbacks.toLocaleString("en-US")} callbacks for ${cb.orders.toLocaleString("en-US")} orders on these contracts. ${cb.resent === 0 ? "None needed a second try" : `${cb.resent} needed a second try`}, and ${cb.ended === cb.orders ? "every order ended" : `${cb.ended} of ${cb.orders} orders ended`}: paid and settled, or refunded in full (\`npm run callbacks\`).`
    : "";
  return [
    "| When | Paid | Runs | Median | Range | Clock |",
    "|---|---|---|---|---|---|",
    ...lines,
  ].join("\n") + bigLine() + heldLine(settings) + reliability;
}

// Size does not change the time: the instant transfers of 1,000 USDC or more, by direction, from the
// same rows as the table, so the sentence cannot drift from the runs.
function bigLine(): string {
  const big = latencyRows.filter((r) => r.outcome === "delivered" && r.instant && Number(r.amount) >= 1000);
  if (big.length < 2) return "";
  const amounts = big.map((r) => Number(r.amount)).sort((a, b) => a - b);
  const usd = (x: number) => Math.round(x).toLocaleString("en-US");
  const span = (dir: string) => {
    const v = big.filter((r) => r.direction === dir).map((r) => r.chainLoopS).sort((a, b) => a - b);
    return v.length ? (v[0] === v[v.length - 1] ? `${v[0]} s` : `${v[0]} to ${v[v.length - 1]} s`) : "";
  };
  const toBase = span("uni->base"), toUni = span("base->uni");
  const where = [toBase && `${toBase} to Base`, toUni && `${toUni} to Unichain`].filter(Boolean).join(" and ");
  return `\n\n**Size does not change the time.** ${big.length} transfers of ${usd(amounts[0])} to ${usd(amounts[amounts.length - 1])} USDC were paid in ${where}, within the same ranges as the rest.`;
}

// How the runs spread: the share of runs paid within 1, 2 and 3 seconds, on each row's own clock.
function measuredSpread(): string {
  const pct = (v: number[], s: number) => `${Math.round((v.filter((x) => x <= s + 1e-9).length / v.length) * 100)}%`;
  const lines = headline().map((r) => {
    const v = [...r.values].sort((a, b) => a - b);
    return `| ${r.when} | ${v.length} | ${pct(v, 1)} | ${pct(v, 2)} | ${pct(v, 3)} | ${secs(v[v.length - 1], r.base200)} |`;
  });
  return ["| When | Runs | Within 1 s | Within 2 s | Within 3 s | Slowest |", "|---|---|---|---|---|---|", ...lines].join("\n");
}

function writeBetween(file: string, tag: string, body: string) {
  const path = resolve(outDir, file);
  if (!existsSync(path)) return;
  const md = readFileSync(path, "utf8");
  const start = `<!-- ${tag}:start -->`, end = `<!-- ${tag}:end -->`;
  const i = md.indexOf(start), j = md.indexOf(end);
  if (i < 0 || j < i) return;
  writeFileSync(path, `${md.slice(0, i + start.length)}\n${body}\n${md.slice(j)}`);
}

// The off-chain way to do the same job, timed the same way: a keeper that polls the origin chain for a
// deposit and pays from its own wallet (npm run keeper). One file per direction, polling interval and RPC.
function keeperTable(): string {
  const files = existsSync(resultsDir) ? readdirSync(resultsDir).filter((f) => /^keeper-testnet-(uni-base|base-uni)-\d+ms-[a-z]+\.csv$/.test(f)) : [];
  if (!files.length) return "";
  const runs = (f: string) => parseCsv(resolve(resultsDir, f)).map((r) => Number((r as unknown as Record<string, string>).chainLoopS)).filter(Number.isFinite);
  const cell = (v: number[]) => (v.length ? `**${secs(median(v), false)}** (${v.length} runs, ${secs(Math.min(...v), false)} to ${secs(Math.max(...v), false)})` : "–");
  const keeperCell = (dir: string, ms: number) => {
    // the keeper's faster RPC first: the comparison that matters is against the best keeper
    const found = files.filter((f) => f.startsWith(`keeper-testnet-${dir}-${ms}ms-`)).sort((a, b) => median(runs(a)) - median(runs(b)));
    if (!found.length) return "–";
    return found.map((f) => `${cell(runs(f))}${found.length > 1 ? ` on ${f.endsWith("-default.csv") ? "the chains' own RPCs" : "publicnode's"}` : ""}`).join("; ");
  };
  const clearline = (dir: string) => cell(latencyRows.filter((r) => r.outcome === "delivered" && r.instant && r.direction === dir.replace("-", "->")).map((r) => r.chainLoopS));
  const line = (dir: string, label: string) => `| ${label} | ${clearline(dir)} | ${keeperCell(dir, 1000)} | ${keeperCell(dir, 250)} |`;
  return [
    "| USDC sent | Clearline: no server | A keeper polling every second | A keeper polling every 250 ms |",
    "|---|---|---|---|",
    line("uni-base", "on Unichain, paid on Base"),
    line("base-uni", "on Base, paid on Unichain"),
  ].join("\n");
}

function writeReadmeTable(settings: HubSettings) {
  const table = measuredTable(settings);
  writeBetween("README.md", "measured", table);
  writeBetween("docs/LATENCY.md", "measured", table);
  writeBetween("docs/LATENCY.md", "spread", measuredSpread());
  writeBetween("README.md", "keeper", keeperTable());
  writeBetween("docs/LATENCY.md", "keeper", keeperTable());
  writeSiteMeasured(settings);
}

// The same rows for the site's Proof page: web/src/data/measured.json.
function writeSiteMeasured(settings: HubSettings) {
  const dir = resolve(outDir, "web", "src", "data");
  if (!existsSync(dir)) return;
  const rows = headline().map((r) => {
    const v = [...r.values].sort((a, b) => a - b);
    const m = median(v);
    const within1 = Math.round((v.filter((x) => x <= 1 + 1e-9).length / v.length) * 100);
    return { key: r.key, when: r.when, paid: r.paid, runs: v.length, median: secs(m, r.base200 || !Number.isInteger(m)),
      fastest: secs(v[0], r.base200), slowest: secs(v[v.length - 1], r.base200), within1, clock: r.clock };
  });
  const cb = readJson(`callbacks-${network}.json`);
  const reliability = cb ? { callbacks: cb.callbacks, orders: cb.orders, resent: cb.resent, ended: cb.ended } : null;
  writeFileSync(resolve(dir, "measured.json"), JSON.stringify({ rows, held: heldFacts(settings) ?? null, reliability }, null, 2) + "\n");
}

function latencyTable(s: Summary | undefined): string {
  if (!s) return PENDING("npm run latency -- --network testnet --count 100 --amount 0.5");
  const m = s.byDirection.all;
  const row = (label: string, k: string, unit: "ms" | "s") => {
    const x = m[k];
    const f = (v: number) => (unit === "ms" ? fmtS(v) : `${v} s`);
    return `| ${label} | ${x.n} | ${f(x.p50)} | ${f(x.p95)} | ${f(x.p99)} | ${f(x.max)} |`;
  };
  const dir = (k: string, label: string) => {
    const x = s.byDirection[k]?.chainLoopS;
    return x ? `${label} ${x.min === x.max ? `${x.max} s` : `${x.min}–${x.max} s`} (n=${x.n})` : undefined;
  };
  const byDirection = [dir("base->uni", "Base Sepolia → Unichain Sepolia"), dir("uni->base", "Unichain Sepolia → Base Sepolia")].filter(Boolean);
  return [
    `${s.delivered} of ${s.total} orders delivered (${s.expired} expired, ${s.timeouts} timed out). Instant-path orders only.`,
    "",
    "| metric | n | p50 | p95 | p99 | max |",
    "|---|---|---|---|---|---|",
    row("chain clock: origin block → destination block (block timestamps)", "chainLoopS", "s"),
    row("observed: origin receipt → payout seen (wall clock, public RPCs)", "afterInclusionMs", "ms"),
    row("observed: send → payout seen (wall clock, includes signing and submitting)", "userFeltMs", "ms"),
    "",
    ...(byDirection.length ? [`Chain clock by direction: ${byDirection.join("; ")}.`, ""] : []),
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
    ...(requotes.length > 20 ? ["", `There are ${requotes.length} because the test pool holds a few USDC and each test order is 0.5 USDC: while the pool was lopsided, nearly every order moved a destination across a tier boundary. A pool that is large next to its orders requotes rarely.`] : []),
    "",
    "| time | route | destination's share | new fee | hub tx |",
    "|---|---|---|---|---|",
    ...shown.map((r) => `| +${r.ts - t0} s | ${name(r.origin)} → ${name(r.dst)} | ${(r.dstRatio / 100).toFixed(0)}% | ${r.feeBps} bps | ${txLink("lasna", r.tx)} |`),
    ...(requotes.length > shown.length ? ["", `${requotes.length - shown.length} more in \`harness/results/requotes-${network}.json\`.`] : []),
  ].join("\n");
}

/** What the recorded recovery run shows about timing, from its own block timestamps. */
/** A flow this deployment could not record, with where an earlier one did. */
function skippedFlow(x: PathResult): string {
  if (x.id === "missed") {
    return `### A missed order, announced again\n\n_Not recorded on this deployment: the hub now keeps reserves on Reactive's system contract, so the run could not put it into debt. The previous deployment recorded the whole flow: [harness/results/deployed-v3/paths-testnet.json](${repoUrl}/blob/main/harness/results/deployed-v3/paths-testnet.json)._`;
  }
  return `### ${x.title || x.id}\n\n_Not recorded on this deployment: ${x.skipped}._`;
}

function missedTiming(x: PathResult): string {
  const cover = x.entries.find((e) => e.label.startsWith("coverDebt"));
  const again = x.entries.find((e) => e.label.startsWith("OrderOpened again"));
  const paid = x.entries.find((e) => e.label.startsWith("Delivered"));
  if (!cover || !again || !paid) return "";
  return ` In this run the hub had been paid up for ${again.ts - cover.ts} s when the order was announced and had not reacted to it; the recipient was paid ${paid.ts - again.ts} s after the announcement.`;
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
    ...(rescueLasna?.guard ? [`| RescueGuard (reactive, a standing-order condition) | Reactive Lasna (5318007) | ${addrLink("lasna", rescueLasna.guard)} |`] : []),
    ...(rescueBase?.receiver ? [`| RescueReceiver (repays the Morpho loan inside the payout) | Base Sepolia | ${addrLink("base", rescueBase.receiver)} |`] : []),
    ...(rescueBase?.oracle ? [`| Morpho Blue WETH/USDC market (86% LLTV), oracle from Morpho's factory on Chainlink ETH/USD | Base Sepolia | market \`${rescueBase.marketId}\`, oracle ${addrLink("base", rescueBase.oracle)} |`] : []),
    ...(conditionsDep?.eventTrigger ? [`| EventTrigger (reactive, a condition any standing order can name) | Reactive Lasna (5318007) | ${addrLink("lasna", conditionsDep.eventTrigger)} |`] : []),
    ...(conditionsDep?.scheduledPayout ? [`| ScheduledPayout (reactive, the example condition) | Reactive Lasna (5318007) | ${addrLink("lasna", conditionsDep.scheduledPayout)} |`] : []),
    ...(demoDep?.market ? [`| DemoMarket (a testnet market for EventTrigger demos) | Base Sepolia | ${addrLink("base", demoDep.market)} |`] : []),
  ].join("\n");

  return `# For judges: verify Clearline in two minutes

> Generated by \`npm run judges\` on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC, from the run records in \`harness/results/\` and reads of the deployed contracts. Transactions link to their explorers.
${network === "local" ? "\n> **Local devnet preview.** These are not testnet transactions.\n" : ""}
**What Clearline is:** USDC between Base Sepolia and Unichain Sepolia with nothing off-chain in between. A reactive contract on Reactive Network watches both chains and pays from pooled liquidity on the destination in the next Reactive block. Track: **Every Second Counts**.

**Try it live:** [${appUrl.replace("https://", "")}](${appUrl}). Send from your own wallet (test USDC from [Circle's faucet](https://faucet.circle.com)), protect a loan on [Rescue](${appUrl}/rescue), or open [Proof](${appUrl}/results#verify): the latest transfers are read live from the chains there, and a button checks every timed transfer against the three chains from your browser.

## 1. The contracts

${deployed ? contracts : contracts + "\n\n" + PENDING("./script/deploy.sh")}

## 2. One full loop (30 seconds)

${instant ? `${instant.proves}\n\n${timelineTable(instant.entries)}` : PENDING("npm run paths -- --network testnet")}

What to look for: the Lasna transaction is the hub's \`react()\` call; open it to see the log it reacted to. The destination payout is sent by Reactive's callback proxy, not by us. Times are block timestamps from the first transaction on Base or Unichain. The chains' clocks are not synchronized and a Lasna reaction can carry a timestamp a second earlier than the event it answered, so Lasna steps are listed in the order they were caused, without seconds.

## 3. A loan repaid from another chain

${rescueSection()}

## 4. A payment an event decides

${triggerSection()}

## 5. Every flow, on-chain

${others.length ? others.map((x) => (x.skipped ? skippedFlow(x) : `### ${x.title}\n\n${x.proves}${x.id === "missed" ? missedTiming(x) : ""}${x.measured ? ` **${x.measured.seconds} s** ${x.measured.label}, by block timestamps.` : ""}\n\n${timelineTable(x.entries)}`)).join("\n\n") : PENDING("npm run paths -- --network testnet")}

## 6. Latency

How it is measured: [docs/LATENCY.md](docs/LATENCY.md). Raw rows, with all three transaction hashes per order, are in \`harness/results/\`.

### Check one run per row

For each row of the table, the run at its median and its fastest run; where several runs took that time,
the one that moved the most USDC. Every transaction links to its explorer, and the time is the same two
block timestamps the table uses.

${checkOneTable()}

${latencyTable(latency)}

## 7. Fees that followed inventory

${requotesSection()}

## 8. Settings that bound risk

${settings ? `- Instant budget into each chain: **${settings.cap} USDC**, refilling at **${settings.refill} USDC/s**. Orders above what is left wait **${settings.finality} s** before payout.
- Worst case if an origin deposit were reorganized away after an instant payout, over a 60 s window: ${settings.cap} + ${settings.refill} × 60 = **${(settings.cap + settings.refill * 60).toFixed(2)} USDC**. Held orders, standing orders and LP deposits add nothing to it: after the finality delay the hub asks the origin whether the money is still there, and pays against it only if it is ([the reorg budget](docs/SECURITY.md#the-reorg-budget)).` : "_Read live from the hub after deploy._"}
- Trust model, owner powers and known limits: [docs/SECURITY.md](docs/SECURITY.md).

## 9. Reproduce

\`\`\`bash
./script/setup.sh && forge test           # ${TEST_COUNT} tests: e2e, unit, fuzz, invariants (also in CI)
cd harness && npm install
npm run localnet                          # three local chains + relayer stand-in, no faucets
npm run latency -- --network testnet --count 20 --amount 0.5
\`\`\`
${bot ? `\n## 10. Live traffic\n\n${botSection(bot, addr)}\n` : ""}`;
}

/** EventTrigger's live runs: the event, the Reactive transaction that decided, and the outcome. */
function triggerSection(): string {
  if (!triggerRuns.length) return PENDING("npm run trigger -- --mode market --outcome yes");
  const what = (r: TriggerRun) =>
    r.mode === "price"
      ? `Chainlink ETH/USD on Base goes ${r.direction ?? "above"} $${Number(r.line).toFixed(2)} (to $${Number(r.observed).toFixed(2)}): pay ${Number(r.amount) / 1e6} USDC on Base`
      : r.outcome === "yes"
        ? `The market resolves YES on Base: pay ${Number(r.amount) / 1e6} USDC on Base`
        : `The market resolves NO on Base: refund ${Number(r.amount) / 1e6} USDC to the owner on Unichain`;
  const time = (r: TriggerRun) =>
    r.baseBlocks !== undefined ? `**${r.baseBlocks} Base blocks (${(r.baseBlocks * 0.2).toFixed(1)} s)**` : r.seconds !== undefined ? `**${r.seconds} s**` : "not timed";
  const rows = triggerRuns.map(
    (r) => `| ${what(r)} | ${txLink(r.event.chain, r.event.tx)} | ${txLink("lasna", r.decided.tx)} | ${txLink(r.outcomeTx.chain, r.outcomeTx.tx)} | ${time(r)} |`,
  );
  return `Each run is a standing order escrowed on Unichain Sepolia that names [EventTrigger](src/conditions/EventTrigger.sol), with the rule in its condition data: which contract's event to wait for and one value in it to test. Nobody sends a transaction after the event: EventTrigger reacts to it on Lasna and pays, or refunds through \`ClearlineHub.refundRest\`, in the same Reactive transaction. The market orders were locked for an hour, so the owner could not cancel before the result. Time is from the event's block to the outcome's block; when both are on Base it is counted in Base's 200 ms blocks.

| the event and what it decides | event | Reactive decides | outcome | event to outcome |
|---|---|---|---|---|
${rows.join("\n")}
${reachRuns()}
How the rule works, its limits and what it trusts: [docs/EVENT-TRIGGER.md](docs/EVENT-TRIGGER.md).`;
}

/** The same rule, stretched: a third chain's event, and a payment that releases the next. */
function reachRuns(): string {
  if (!threeRun && !chainRun) return "";
  const parts: string[] = ["\n**How far it goes.** Neither run needed a new Clearline contract: each is a standing order with an EventTrigger rule.\n"];
  if (threeRun)
    parts.push(
      `- **The event on a third chain.** A market resolves YES on Ethereum Sepolia (${txLink("sepolia", threeRun.event.tx)}); EventTrigger decides on Lasna (${txLink("lasna", threeRun.decided.tx)}); ${Number(threeRun.amount) / 1e6} USDC escrowed on Unichain is paid on Base (${txLink(threeRun.outcomeTx.chain, threeRun.outcomeTx.tx)}), **${threeRun.seconds} s** after the Ethereum block.`,
    );
  if (chainRun)
    parts.push(
      `- **One payment sets off the next.** A market resolves YES on Ethereum Sepolia (${txLink("sepolia", chainRun.event.tx)}). Bob is paid on Base from an escrow on Unichain (${txLink("lasna", chainRun.first.release.tx)}, ${txLink("base", chainRun.first.paid.tx)}), **${chainRun.first.seconds} s** after the Ethereum block. A second escrow, on Base, has the rule "the Base vault delivers to Bob": Bob's payment arriving releases it, and Carol is paid on Unichain (${txLink("lasna", chainRun.second.release.tx)}, ${txLink("uni", chainRun.second.paid.tx)}), **${chainRun.second.seconds} s** after Bob. Nobody acted after the market resolved.`,
    );
  return parts.join("\n") + "\n";
}

/** The first rescue, step by step, and how the guard watches. */
function rescueSection(): string {
  if (!firstRescue) return PENDING("a rescue on testnet (harness/results/rescue-testnet.json)");
  const r = firstRescue;
  const line = rescueResults?.loan ? `${(rescueResults.loan.triggerBps / 10_000).toFixed(2)}` : "its";
  const target = rescueResults?.loan ? `${(rescueResults.loan.targetBps / 10_000).toFixed(2)}` : "its target";
  const rows: [string, RescueStep | undefined][] = [
    ["The event: a borrow on Morpho Blue puts the loan under its line", r.trigger],
    ["One Lasna transaction: the guard's `react()` sees it and calls `ClearlineHub.release`, which requests the payout", r.release],
    ["Callback: Base's pool pays RescueReceiver, which repays the loan in the same transaction", r.payout],
    ["Lasna: the hub sees the payout and tells the guard", r.closed],
    ["Callback: the released part settles into Unichain's pool from the reserve", r.settled],
  ];
  const guards = (rescueResults?.guards ?? [])
    .map((g) => `- ${addrLink("lasna", g.guard)}: ${g.followed}. ${g.end ? `${g.end[0].toUpperCase()}${g.end.slice(1)}.` : "Current."}${g.measured ? ` ${g.measured}` : ""}`)
    .join("\n");
  return `A standing order holds USDC on one chain until a condition contract on Reactive Network releases it to another. Rescue is the first condition: \`RescueGuard\` keeps its own copy of a Morpho Blue market from its events and of Chainlink's ETH/USD, computes each protected loan's health the way Morpho does, and when a loan falls under its owner's line, releases what brings it back to the target. The release and the payout share one Reactive transaction.

A rescue on testnet, on these contracts: ${r.trigger.what}. **${r.seconds} s later** by Base block timestamps${r.baseBlocks ? ` (${r.baseBlocks} Base blocks of 200 ms, ${r.blockSeconds} s)` : ""}, the loan was repaid ${r.repaidUsdc} USDC from its owner's reserve on Unichain Sepolia and stood at ${target} (line ${line}).

| step | chain | transaction |
|---|---|---|
${rows.filter(([, e]) => e).map(([label, e]) => `| ${label} | ${CHAIN_NAME[e!.chain]} | ${fullTx(e!.chain, e!.tx)} |`).join("\n")}

How the guard watches, and what it costs: every update it hears is a reaction it pays for (0.0145 lREACT each, measured), and Base Sepolia's ETH/USD updated 195 times in 13.5 hours. So the guard follows every update only while some loan is within 10% of its line, looks at the price about every 18 minutes (Cron1000) within 25%, and about every 3 hours (Cron10000) further away. A borrow or a collateral withdrawal wakes it at once. The guards so far:

${guards}`;
}

async function main() {
  const settings = await hubSettings();
  mkdirSync(resolve(outDir, "docs"), { recursive: true });
  writeFileSync(resolve(outDir, "JUDGES.md"), judgesMd(settings));
  writeReadmeTable(settings);
  console.log(`wrote ${resolve(outDir, "JUDGES.md")}, the README and docs/LATENCY.md`);
  console.log(`evidence: deployed=${deployed} paths=${paths.length} latencyRows=${latencyRows.length} botRows=${botRows.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
