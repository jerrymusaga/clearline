/**
 * Rescues at varied depths, live on testnet:
 *
 *   npm run rescue-bench -- --runs 15 --reserve 40
 *
 * Each run borrows on Morpho Blue just enough to take the protected loan's health to a random point
 * under its line (1.18 to 1.29, against a 1.30 line), then times RescueGuard's repayment from the
 * reserve on Unichain: from the borrow's Base block to the repayment's Base block (200 ms each). The
 * plan is replaced with a fresh reserve when the old one cannot cover a run. Writes
 * results/benchmark-rescue-varied-testnet.json after every run.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { encodeAbiParameters, parseAbi, parseEventLogs, parseEther, parseUnits, type Address, type Hex } from "viem";
import { legClients, lasnaClient } from "./clients.js";
import { arg, loadNetwork, ROOT, sleep } from "./config.js";
import { assertFunded } from "./measure.js";

const net = loadNetwork("testnet");
const base = legClients(net.base, net.keys[0]);
const uni = legClients(net.uni, net.keys[0]);
const lasna = lasnaClient(net);
const dep = (f: string) => JSON.parse(readFileSync(resolve(ROOT, "deployments", f), "utf8"));
const rb = dep("rescue-84532.json");
const guard = dep("rescue-lasna.json").guard as Address;
const borrower = base.account.address;
const market = { loanToken: base.leg.token, collateralToken: rb.weth as Address, oracle: rb.oracle as Address, irm: rb.irm as Address, lltv: BigInt(rb.lltv) };
const marketId = rb.marketId as Hex;
const OUT = resolve(ROOT, "harness", "results", "benchmark-rescue-varied-testnet.json");

const morphoAbi = parseAbi([
  "function position(bytes32 id, address user) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
  "function borrow((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams, uint256 assets, uint256 shares, address onBehalf, address receiver) returns (uint256, uint256)",
]);
const oracleAbi = parseAbi(["function price() view returns (uint256)"]);
const guardAbi = parseAbi(["function plans(address) view returns (bytes32 standingId, uint128 remaining, uint32 triggerBps, uint32 targetBps, uint16 feeBps, bool active, bool listed)"]);
const hubAbi = parseAbi([
  "function standing(bytes32) view returns (address owner, address condition, uint256 remaining, bool cancelled, uint64 armedAt, uint32 releases, bool confirmed)",
  "event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)",
]);
const spokeAbi = parseAbi([
  "function openStanding(uint256 dstChainId, address recipient, uint256 amount, address condition, bytes conditionData, bytes payoutData, uint64 lockedUntil) returns (bytes32)",
  "function cancelStanding(bytes32 standingId)",
  "event StandingOpened(bytes32 indexed standingId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address owner, address recipient, uint256 amount, uint16 feeBps, uint64 lockedUntil, address condition, bytes conditionData, bytes payoutData) standing)",
]);
const erc20 = parseAbi(["function approve(address, uint256) returns (bool)"]);
const rescued = parseAbi(["event RescueApplied(address indexed borrower, bytes32 indexed orderId, uint256 repaid, uint256 returned)"])[0];

const LINE = 1.3, TARGET = 1.45;
const runs = Number(arg("runs", "15"));
const reserve = parseUnits(arg("reserve", "40"), 6);
const gapS = Number(arg("gap", "30"));
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);

/** Morpho's share maths: debt rounded up, with its virtual shares and assets. */
const toAssetsUp = (shares: bigint, assets: bigint, total: bigint) => (shares * (assets + 1n) + (total + 1_000_000n) - 1n) / (total + 1_000_000n);
async function loan() {
  const [[, borrowShares, collateral], m, price] = await Promise.all([
    base.client.readContract({ address: rb.morpho, abi: morphoAbi, functionName: "position", args: [marketId, borrower] }),
    base.client.readContract({ address: rb.morpho, abi: morphoAbi, functionName: "market", args: [marketId] }),
    base.client.readContract({ address: market.oracle, abi: oracleAbi, functionName: "price" }),
  ]);
  const debt = toAssetsUp(borrowShares, m[2], m[3]);
  const power = (((collateral * price) / 10n ** 36n) * market.lltv) / 10n ** 18n;
  return { debt, power, health: debt === 0n ? Infinity : Number((power * 10_000n) / debt) / 10_000 };
}

async function plan() {
  const p = await lasna.readContract({ address: guard, abi: guardAbi, functionName: "plans", args: [borrower] });
  return { standingId: p[0], remaining: p[1], active: p[5] };
}

/** A plan with at least `need` left; otherwise cancel it (the rest comes back) and open one with `reserve`. */
async function ensurePlan(need: bigint) {
  let p = await plan();
  if (p.active && p.remaining >= need) return p;
  if (p.active) {
    log(`plan has ${Number(p.remaining) / 1e6} USDC left; replacing it with ${Number(reserve) / 1e6}`);
    await uni.client.waitForTransactionReceipt({
      hash: await uni.wallet.writeContract({ address: uni.leg.spoke, abi: spokeAbi, functionName: "cancelStanding", args: [p.standingId], chain: uni.leg.chain, account: uni.account }),
    });
    for (let i = 0; i < 120 && (await plan()).active; i++) await sleep(2000);
  }
  await uni.client.waitForTransactionReceipt({
    hash: await uni.wallet.writeContract({ address: uni.leg.token, abi: erc20, functionName: "approve", args: [uni.leg.spoke, reserve], chain: uni.leg.chain, account: uni.account }),
  });
  const conditionData = encodeAbiParameters([{ type: "address" }, { type: "uint32" }, { type: "uint32" }], [borrower, Math.round(LINE * 10_000), Math.round(TARGET * 10_000)]);
  const payoutData = encodeAbiParameters([{ type: "address" }], [borrower]);
  const receipt = await uni.client.waitForTransactionReceipt({
    hash: await uni.wallet.writeContract({
      address: uni.leg.spoke, abi: spokeAbi, functionName: "openStanding",
      args: [BigInt(base.leg.chain.id), rb.receiver as Address, reserve, guard, conditionData, payoutData, 0n],
      chain: uni.leg.chain, account: uni.account,
    }),
  });
  const id = parseEventLogs({ abi: spokeAbi, eventName: "StandingOpened", logs: receipt.logs })[0].args.standingId!;
  log(`new plan ${id} with ${Number(reserve) / 1e6} USDC; waiting for Clearline to confirm it`);
  for (let i = 0; i < 180; i++) {
    const s = await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "standing", args: [id] }).catch(() => undefined);
    if (s?.[6] && (await plan()).active) return plan();
    await sleep(2000);
  }
  throw new Error("the new plan was not confirmed");
}

type Row = { borrow: { tx: Hex; block: string }; release?: Hex; payout: { tx: Hex; block: string }; healthBefore: number; healthUnder: number; healthAfter: number; borrowed: number; repaid: number; baseBlocks: number; seconds: number };
const file = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : undefined;
const rows: Row[] = file?.hub === net.hub ? file.runs : [];
const save = () => {
  const s = rows.map((r) => r.seconds).sort((a, b) => a - b);
  const median = s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
  writeFileSync(OUT, JSON.stringify({
    note: "Rescues at varied depths on the v6 contracts: each run borrows on Morpho Blue to take the protected loan's health to a random point under its 1.30 line (1.18 to 1.29), and RescueGuard repays it from the borrower's reserve on Unichain back to 1.45. Seconds are counted in Base Sepolia's 200 ms blocks, from the borrow's block to the repayment's block. Recorded with npm run rescue-bench.",
    hub: net.hub, guard, borrower,
    summary: { count: rows.length, median, fastest: s[0] ?? 0, slowest: s[s.length - 1] ?? 0 },
    runs: rows,
  }, null, 2) + "\n");
};

for (let i = 1; i <= runs; i++) {
  await assertFunded(lasna, net.hub, "the hub");
  await assertFunded(lasna, guard, "RescueGuard", parseEther("0.3"));
  const before = await loan();
  const under = 1.18 + Math.random() * 0.11;
  const debtUnder = (before.power * 10_000n) / BigInt(Math.round(under * 10_000));
  const amount = debtUnder - before.debt + 1n;
  if (amount <= 0n) throw new Error(`the loan is already under ${under.toFixed(3)}`);
  const releaseNeed = debtUnder - (before.power * 10_000n) / BigInt(Math.round(TARGET * 10_000));
  const p = await ensurePlan((releaseNeed * 105n) / 100n);
  const lasnaFrom = (await lasna.getBlockNumber()) - 5n;
  const hash = await base.wallet.writeContract({
    address: rb.morpho, abi: morphoAbi, functionName: "borrow", args: [market, amount, 0n, borrower, borrower], chain: base.leg.chain, account: base.account,
  });
  const borrowReceipt = await base.client.waitForTransactionReceipt({ hash });
  log(`run ${i}: borrowed ${Number(amount) / 1e6} USDC, health ${before.health.toFixed(3)} -> about ${under.toFixed(3)} (${hash})`);
  let payout;
  for (let t = 0; t < 240 && !payout; t++) {
    const head = await base.client.getBlockNumber().catch(() => undefined);
    if (head) {
      const from = borrowReceipt.blockNumber > head - 150n ? borrowReceipt.blockNumber : head - 150n;
      payout = (await base.client.getLogs({ address: rb.receiver, event: rescued, args: { borrower }, fromBlock: from, toBlock: head }).catch(() => []))[0];
    }
    if (!payout) await sleep(500);
  }
  if (!payout) throw new Error("no repayment within two minutes");
  const blocks = Number(payout.blockNumber! - borrowReceipt.blockNumber);
  const release = (await lasna.getLogs({ address: net.hub, event: hubAbi[1], args: { standingId: p.standingId }, fromBlock: lasnaFrom }).catch(() => [])).at(-1);
  const after = await loan();
  rows.push({
    borrow: { tx: hash, block: borrowReceipt.blockNumber.toString() }, release: release?.transactionHash ?? undefined,
    payout: { tx: payout.transactionHash!, block: payout.blockNumber!.toString() },
    healthBefore: before.health, healthUnder: Number(under.toFixed(4)), healthAfter: after.health,
    borrowed: Number(amount) / 1e6, repaid: Number(payout.args.repaid) / 1e6, baseBlocks: blocks, seconds: Number((blocks * 0.2).toFixed(1)),
  });
  save();
  log(`run ${i}: repaid ${Number(payout.args.repaid) / 1e6} USDC ${blocks} Base blocks (${(blocks * 0.2).toFixed(1)} s) after the borrow; health now ${after.health.toFixed(3)}`);
  if (i < runs) await sleep(gapS * 1000);
}
log(`done: ${rows.length} rescues recorded in ${OUT}`);
