/**
 * Summarize latency CSVs into p50/p90/p95/p99/max tables (markdown + JSON for the dashboard).
 *   npm run report -- results/latency-testnet-*.csv
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";

export const COLUMNS = [
  "i", "direction", "orderId", "amount", "outcome", "instant",
  "openTx", "openBlock", "openTs", "lasnaTx", "lasnaBlock", "lasnaTs", "deliverTx", "deliverBlock", "deliverTs",
  "submitMs", "includedMs", "deliveredMs", "userFeltMs", "inclusionMs", "afterInclusionMs",
  "chainLoopS", "reactLegS", "callbackLegS",
] as const;

export type Row = {
  i: number; direction: string; orderId: string; amount: number; outcome: "delivered" | "expired" | "timeout"; instant: boolean;
  openTx: string; openBlock: number; openTs: number; lasnaTx: string; lasnaBlock: number; lasnaTs: number;
  deliverTx: string; deliverBlock: number; deliverTs: number;
  submitMs: number; includedMs: number; deliveredMs: number; userFeltMs: number; inclusionMs: number; afterInclusionMs: number;
  chainLoopS: number; reactLegS: number; callbackLegS: number;
};

type Stats = { n: number; mean: number; p50: number; p90: number; p95: number; p99: number; max: number; min: number };
export type Summary = {
  generatedAt: string;
  total: number;
  delivered: number;
  expired: number;
  timeouts: number;
  byDirection: Record<string, Record<string, Stats>>;
};

// The per-leg columns stay in the CSV but are not summarized: the chains' clocks are not synchronized,
// so "origin block -> Lasna block" is often -1 s.
const METRICS = ["userFeltMs", "afterInclusionMs", "inclusionMs", "chainLoopS"] as const;

function stats(xs: number[]): Stats {
  const v = xs.filter((x) => x >= 0).sort((a, b) => a - b);
  const pick = (p: number) => (v.length ? v[Math.min(v.length - 1, Math.ceil((p / 100) * v.length) - 1)] : NaN);
  return {
    n: v.length,
    mean: v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : NaN,
    p50: pick(50), p90: pick(90), p95: pick(95), p99: pick(99),
    max: v.length ? v[v.length - 1] : NaN, min: v.length ? v[0] : NaN,
  };
}

export function summarize(rows: Row[]): Summary {
  const delivered = rows.filter((r) => r.outcome === "delivered" && r.instant);
  const groups: Record<string, Row[]> = { all: delivered };
  for (const r of delivered) (groups[r.direction] ??= []).push(r);
  const byDirection: Summary["byDirection"] = {};
  for (const [k, rs] of Object.entries(groups)) {
    byDirection[k] = Object.fromEntries(METRICS.map((m) => [m, stats(rs.map((r) => Number(r[m])))]));
  }
  return {
    generatedAt: new Date().toISOString(),
    total: rows.length,
    delivered: rows.filter((r) => r.outcome === "delivered").length,
    expired: rows.filter((r) => r.outcome === "expired").length,
    timeouts: rows.filter((r) => r.outcome === "timeout").length,
    byDirection,
  };
}

const LABELS: Record<string, string> = {
  userFeltMs: "user-felt: submit -> funds on destination (ms)",
  afterInclusionMs: "reactive loop: origin receipt -> Delivered seen (ms)",
  inclusionMs: "origin inclusion: submit -> receipt (ms)",
  chainLoopS: "chain clock: origin block -> destination block (s)",
};

export function toMarkdown(s: Summary): string {
  const lines = [
    `Orders: ${s.total} | delivered ${s.delivered} | expired ${s.expired} | timeouts ${s.timeouts}`,
    "Instant-path deliveries only (delayed-path orders wait the finality delay by design).",
    "",
  ];
  for (const [dir, m] of Object.entries(s.byDirection)) {
    lines.push(`### ${dir}`, "", "| metric | n | p50 | p90 | p95 | p99 | max |", "|---|---|---|---|---|---|---|");
    for (const k of METRICS) {
      const x = m[k];
      lines.push(`| ${LABELS[k]} | ${x.n} | ${x.p50} | ${x.p90} | ${x.p95} | ${x.p99} | ${x.max} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function printSummary(s: Summary) {
  console.log("\n" + toMarkdown(s));
}

export function parseCsv(path: string): Row[] {
  const [head, ...lines] = readFileSync(path, "utf8").trim().split("\n");
  const cols = head.split(",");
  return lines.map((l) => {
    const cells = l.split(",");
    const o: Record<string, unknown> = {};
    cols.forEach((c, i) => {
      const v = cells[i];
      o[c] = c === "instant" ? v === "true" : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    });
    return o as Row;
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2).filter((a) => a.endsWith(".csv"));
  if (files.length === 0) {
    console.error("usage: npm run report -- results/latency-*.csv");
    process.exit(1);
  }
  const rows = files.flatMap(parseCsv);
  const s = summarize(rows);
  printSummary(s);
  const base = resolve(dirname(files[0]), "summary");
  writeFileSync(`${base}.json`, JSON.stringify(s, null, 2));
  writeFileSync(`${base}.md`, toMarkdown(s));
  console.log(`wrote ${base}.json and ${base}.md`);
}
