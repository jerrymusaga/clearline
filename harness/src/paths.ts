/**
 * Runs every Clearline flow once, on-chain, and records each flow's transactions across the three
 * chains. JUDGES.md is generated from the result.
 *
 *   instant    within budget: paid in the next Reactive block, escrow settled into the pool
 *   delayed    over budget: waits finalityDelay, then paid
 *   expired    destination short of liquidity, deadline passes: expired there, refunded in full
 *   drained    destination short of liquidity, an LP deposit arrives: paid in that same transaction
 *   lp         LP deposits, the deposit is confirmed, shares minted on the hub, withdrawal approved and paid
 *   lpwait     a withdrawal on a short chain waits in line; a transfer's escrow settles there and pays it
 *
 *   npm run paths -- --network testnet
 *   npm run paths -- --network testnet --only instant,lp
 *
 * The delayed flow needs the hub owner's key: it sets the destination's instant budget to force the
 * flow and always restores it. The two destination-short flows have the LP key withdraw Unichain's
 * liquidity first and deposit it back afterwards, so the pool ends as it started. Pause the traffic
 * bot while this runs: its orders would compete for the same liquidity.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createWalletClient, formatUnits, http, maxUint256, parseEventLogs, parseUnits, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { erc20Abi, hubAbi, payableAbi, spokeAbi } from "./abi.js";
import { solve } from "./solver.js";
import { recordRequotes } from "./requotes.js";
import { amountPicker, arg, lasna as lasnaChain, LASNA_TIP, loadNetwork, sleep } from "./config.js";
import { legClients, type LegClients } from "./clients.js";
import {
  ensureFunds, ev, makeCtx, openOrder, orderTimeline, usdcBalance, waitHubStage, waitLog, waitOutcome, type Entry, type Ctx,
  blockAt, watchLogs, type Opened,
  assertHubCanReact,
} from "./measure.js";

const DELAYED = 1;
const SETTLED = 7;
const REFUNDED = 8;

export type PathResult = {
  id: string;
  title: string;
  proves: string;
  orderId?: Hex;
  amount?: number;
  entries: Entry[];
  skipped?: string;
  /** One measured interval inside the flow, block timestamps apart. */
  measured?: { label: string; seconds: number };
};

const net = loadNetwork();
const ctx: Ctx = makeCtx(net);
const amount = parseUnits(arg("amount", "0.5"), 6);
const only = arg("only", "instant,delayed,solver,missed,expired,drained,lpwait,lp").split(",");
/** Run each flow this many times in a row. With lpwait, the runs are also written as a benchmark. */
const repeat = Math.max(1, Number(arg("repeat", "1")));
const owner = privateKeyToAccount(net.keys[0]);
const lasnaWallet = createWalletClient({
  account: owner,
  chain: { ...lasnaChain, rpcUrls: { default: { http: [net.lasnaRpc] } } },
  transport: http(net.lasnaRpc),
});
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function setBudget(dst: number, capacity: bigint, refill: bigint) {
  const h = await lasnaWallet.writeContract({ address: net.hub, abi: hubAbi, functionName: "setBudget", args: [BigInt(dst), capacity, refill], ...LASNA_TIP });
  await ctx.lasna.waitForTransactionReceipt({ hash: h });
}

/** Run `fn` with the instant budget into `dst` temporarily set, restoring it afterwards. */
async function withBudget<T>(dst: number, capacity: bigint, refill: bigint, fn: () => Promise<T>): Promise<T> {
  const [cap0, refill0] = await ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "budgets", args: [BigInt(dst)] });
  await setBudget(dst, capacity, refill);
  try {
    return await fn();
  } finally {
    await setBudget(dst, cap0, refill0);
  }
}

async function waitHubLog(event: string, args: Record<string, unknown>, fromBlock: bigint, timeoutS: number) {
  const started = Date.now();
  const poll = watchLogs(ctx.lasna, { address: net.hub, event: ev(hubAbi, event), args }, fromBlock);
  while (Date.now() - started < timeoutS * 1000) {
    const logs = await poll();
    if (logs.length > 0) return logs[0];
    await sleep(300);
  }
  throw new Error(`timed out waiting for hub ${event}`);
}

async function entry(c: { client: LegClients["client"] }, chain: Entry["chain"], label: string, tx: Hex, block: bigint, rank: number): Promise<Entry> {
  const b = await blockAt(c.client, block);
  return { chain, label, tx, block: Number(block), ts: Number(b.timestamp), rank };
}

async function liquidity(c: LegClients): Promise<bigint> {
  return c.client.readContract({ address: c.leg.spoke, abi: spokeAbi, functionName: "liquidity" });
}

// ------------------------------------------------------------------------------ flows

async function instant(): Promise<PathResult> {
  const [o, d] = [ctx.base, ctx.uni];
  await ensureFunds(ctx, o, amount);
  const op = await openOrder(ctx, o, d, amount, 600);
  const out = await waitOutcome(d, op.orderId, op.destFrom, op.submitMs, 180);
  if (out.outcome !== "delivered") throw new Error(`instant order ${out.outcome}`);
  await waitLog(o, "Settled", { orderId: op.orderId }, op.originFrom, 180);
  await waitHubStage(ctx, op.orderId, SETTLED);
  return {
    id: "instant", title: "Instant delivery (Base Sepolia → Unichain Sepolia)",
    proves: "The full loop: origin event → hub react on Lasna → payout on the destination, then the escrow settles into the pool.",
    orderId: op.orderId, amount: Number(amount) / 1e6, entries: await orderTimeline(ctx, op.orderId, o, d, op),
  };
}

async function delayed(): Promise<PathResult> {
  const [o, d] = [ctx.uni, ctx.base];
  const finality = Number(await ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "finalityDelay" }));
  await ensureFunds(ctx, o, amount);
  return withBudget(d.leg.chain.id, 1n, 0n, async () => {
    const op = await openOrder(ctx, o, d, amount, Math.max(600, finality * 3));
    log(`delayed: waiting ~${finality}s finality delay`);
    const out = await waitOutcome(d, op.orderId, op.destFrom, op.submitMs, finality + 180);
    if (out.outcome !== "delivered") throw new Error(`delayed order ${out.outcome}`);
    await waitLog(o, "Settled", { orderId: op.orderId }, op.originFrom, 180);
    await waitHubStage(ctx, op.orderId, SETTLED);
    return {
      id: "delayed", title: "Over the instant budget: waits for finality (Unichain Sepolia → Base Sepolia)",
      proves: `An order larger than the destination's instant budget is held for the ${finality}s finality delay, then the hub asks the origin to confirm the escrow is still there, and only then pays. A deposit a reorg removed is never paid for.`,
      orderId: op.orderId, amount: Number(amount) / 1e6, entries: await orderTimeline(ctx, op.orderId, o, d, op),
    };
  });
}

/**
 * An order the pool holds back (over its instant budget) is filled by a solver that only reads
 * the ERC-7683 resolver, and the hub repays it from the origin escrow.
 */
async function solverFlow(): Promise<PathResult> {
  const [o, d] = [ctx.base, ctx.uni];
  const meta = {
    id: "solver", title: "Held for finality, filled by an ERC-7683 solver (Base Sepolia → Unichain Sepolia)",
    proves: "An order the pool will not pay instantly is open to any solver. The solver here is harness/src/solver.ts, which knows only the resolver's address: it resolves the order's payload, executes the one step it is given, and is repaid the escrow on the origin by the hub.",
  };
  if (!d.leg.resolver) return { ...meta, entries: [], skipped: "this deployment has no resolver" };
  await ensureFunds(ctx, o, amount);
  await ensureFunds(ctx, d, amount); // the solver's own funds on the destination
  return withBudget(d.leg.chain.id, 1n, 0n, async () => {
    const op = await openOrder(ctx, o, d, amount, 900);
    const receipt = await o.client.getTransactionReceipt({ hash: op.openTx });
    // The payload is the data of the OrderOpened log: the order, ABI-encoded.
    const payload = receipt.logs.find((l) => l.address.toLowerCase() === o.leg.spoke.toLowerCase() && l.topics[1] === op.orderId)!.data;
    await waitHubStage(ctx, op.orderId, DELAYED);

    const filled = await solve(d, d.leg.resolver!, payload, { [o.leg.chain.id]: o, [d.leg.chain.id]: d }, d.account.address);
    const pay = filled.payments[0];
    log(`solver: filled in ${filled.tx}, expecting ${Number(pay.amount) / 1e6} USDC on chain ${pay.chainId} within ~${pay.estimatedDelaySeconds}s`);
    const paid = watchLogs(o.client, { address: pay.token, event: ev(erc20Abi, "Transfer"), args: { from: pay.sender, to: d.account.address } }, op.originFrom);
    let transfer: any;
    for (const started = Date.now(); Date.now() - started < 180_000 && !transfer; ) {
      transfer = (await paid()).find((l: any) => l.args.value === pay.amount && l.blockNumber > op.openBlock);
      if (!transfer) await sleep(200);
    }
    if (!transfer) throw new Error("the solver was not repaid");
    await waitHubStage(ctx, op.orderId, SETTLED);
    const [fillBlock, payBlock] = await Promise.all([blockAt(d.client, filled.block), blockAt(o.client, transfer.blockNumber)]);
    const repaidAfter = Number(payBlock.timestamp) - Number(fillBlock.timestamp);
    log(`solver: repaid ${repaidAfter}s after the fill`);
    return {
      ...meta,
      proves: `${meta.proves} Repaid ${repaidAfter} s after the fill by block timestamps (the resolver states ${pay.estimatedDelaySeconds} s). Assumptions the resolver named for the solver to check: ${filled.assumptions.join(", ")}.`,
      orderId: op.orderId, amount: Number(amount) / 1e6, entries: await orderTimeline(ctx, op.orderId, o, d, op),
    };
  });
}

// ------------------------------------------------------------------ an order the hub missed

/** Lasna's system contract. On the local devnet it is a mock with a hook that records a debt. */
const SYSTEM: Address = "0x8888888888888888888888888888888888888888";

/**
 * Put the hub in debt the way it happens in practice: it reacts to an event with nothing left to pay
 * for the reaction. Returns what was taken out of the hub, to be given back.
 */
async function putHubInDebt(lp: LegClients): Promise<bigint> {
  const debt = () => ctx.lasna.readContract({ address: SYSTEM, abi: payableAbi, functionName: "debt", args: [net.hub] });
  if (net.name === "local") {
    const h = await lasnaWallet.writeContract({ address: SYSTEM, abi: payableAbi, functionName: "charge", args: [net.hub, 1n] });
    await ctx.lasna.waitForTransactionReceipt({ hash: h });
    return 0n;
  }
  const balance = await ctx.lasna.getBalance({ address: net.hub });
  const h = await lasnaWallet.writeContract({ address: net.hub, abi: hubAbi, functionName: "withdrawReact", args: [balance], ...LASNA_TIP });
  await ctx.lasna.waitForTransactionReceipt({ hash: h });
  // Any event will do. A withdrawal request for more shares than exist is rejected by the hub and moves nothing.
  const h2 = await lp.wallet.writeContract({ chain: null, account: lp.account, address: lp.leg.spoke, abi: spokeAbi, functionName: "requestWithdrawal", args: [maxUint256, 10_000] });
  await lp.client.waitForTransactionReceipt({ hash: h2 });
  for (const started = Date.now(); Date.now() - started < 60_000; ) {
    if ((await debt()) > 0n) return balance;
    await sleep(500);
  }
  await fundHubAndCoverDebt(balance);
  throw new Error("the hub did not go into debt");
}

async function fundHubAndCoverDebt(amount: bigint): Promise<{ hash: Hex; block: bigint }> {
  if (amount > 0n) {
    const h = await lasnaWallet.sendTransaction({ to: net.hub, value: amount, ...LASNA_TIP });
    await ctx.lasna.waitForTransactionReceipt({ hash: h });
  }
  const hash = await lasnaWallet.writeContract({ address: net.hub, abi: hubAbi, functionName: "coverDebt", ...LASNA_TIP });
  const r = await ctx.lasna.waitForTransactionReceipt({ hash });
  return { hash, block: r.blockNumber };
}

/**
 * The hub is in debt when an order is opened, so it never hears of it. Once it is paid up, the order
 * is announced again on the origin and completes.
 */
async function missedFlow(): Promise<PathResult> {
  const [o, d] = [ctx.base, ctx.uni];
  const meta = {
    id: "missed", title: "Opened while the hub was in debt, announced again, then paid (Base Sepolia → Unichain Sepolia)",
    proves: "Reactive Network delivers nothing to a contract in debt, and does not deliver what it missed once the debt is paid. Here the hub is put in debt (its funds are withdrawn and it reacts to one more event), an order is opened, and the hub never hears of it. After the hub is funded again, announce(order) on the origin, which anyone may call, makes the vault emit OrderOpened a second time, and the order completes.",
  };
  await ensureFunds(ctx, o, amount);
  const taken = await putHubInDebt(legClients(o.leg, net.keys[1]));
  log("missed: the hub is in debt");
  let op: Opened | undefined;
  let covered: { hash: Hex; block: bigint };
  try {
    op = await openOrder(ctx, o, d, amount, 900, { evenIfHubCannotReact: true });
    await sleep(15_000); // long enough for the hub to have reacted, had it been able to
    const stage = Number(await ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "stageOf", args: [op.orderId] }));
    if (stage !== 0) throw new Error(`the hub saw the order (stage ${stage}): it was not in debt`);
  } finally {
    covered = await fundHubAndCoverDebt(taken);
  }
  log("missed: the hub never saw the order; funded again, waiting out the announce cooldown");
  const cooldown = Number(await o.client.readContract({ address: o.leg.spoke, abi: spokeAbi, functionName: "ANNOUNCE_COOLDOWN" }));
  while (Number((await o.client.getBlock()).timestamp) < op.openTs + cooldown) await sleep(1000);

  const receipt = await o.client.getTransactionReceipt({ hash: op.openTx });
  const order = parseEventLogs({ abi: spokeAbi, logs: receipt.logs, eventName: "OrderOpened" })[0].args.order;
  const anyone = legClients(o.leg, net.keys[1]);
  const h = await anyone.wallet.writeContract({ chain: null, account: anyone.account, address: o.leg.spoke, abi: spokeAbi, functionName: "announce", args: [order] });
  const r = await o.client.waitForTransactionReceipt({ hash: h });
  const out = await waitOutcome(d, op.orderId, op.destFrom, Date.now(), 180);
  if (out.outcome !== "delivered") throw new Error(`announced order ${out.outcome}`);
  await waitLog(o, "Settled", { orderId: op.orderId }, op.originFrom, 180);
  await waitHubStage(ctx, op.orderId, SETTLED);

  const entries = await orderTimeline(ctx, op.orderId, o, d, op);
  entries.push(await entry({ client: ctx.lasna }, "lasna", "coverDebt(): the hub is funded again and pays what it owes", covered.hash, covered.block, 1));
  entries.push(await entry(o, o.leg.key, "OrderOpened again: announce(order) on the origin", h, r.blockNumber, 1));
  entries.sort((a, b) => a.ts - b.ts || a.rank - b.rank);
  return { ...meta, orderId: op.orderId, amount: Number(amount) / 1e6, entries };
}

// ------------------------------------------------------------------ destination-short flows
//
// To show the queue and expiry without draining the pool, the LP first withdraws almost all of
// Unichain's liquidity, the two flows run with small orders, and the drained flow deposits that
// liquidity back as the very transaction that pays the queued order. The pool ends as it started.

const KEEP = parseUnits("0.2", 6);
let withdrawn = 0n; // LP liquidity taken out of the destination, owed back

/** A deposit is not shares until its chain confirms it, so liquidity put back is not withdrawable at once. */
async function waitDepositsConfirmed(): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    const pending = await ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "totalPendingDeposits" });
    if (pending === 0n) return true;
    if (i === 0) log(`waiting for ${formatUnits(pending, 6)} USDC of deposits to be confirmed`);
    await sleep(5000);
  }
  return false;
}

async function makeDestinationShort(d: LegClients): Promise<string | undefined> {
  if (!(await waitDepositsConfirmed())) return "deposits were not confirmed within 5 minutes";
  const lp = legClients(d.leg, net.keys[1]);
  const L = await liquidity(d);
  if (L <= KEEP) return undefined;
  const [assets, total, mine] = await Promise.all([
    ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "totalAssets" }),
    ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "totalShares" }),
    ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "sharesOf", args: [lp.account.address] }),
  ]);
  if (assets === 0n) return "the pool holds no confirmed assets";
  let shares = ((L - KEEP) * total) / assets;
  if (shares > mine) shares = mine;
  if (shares === 0n) return "the LP key holds no shares to withdraw";
  const lasnaFrom = await ctx.lasna.getBlockNumber();
  const h = await lp.wallet.writeContract({ chain: null, account: lp.account, address: d.leg.spoke, abi: spokeAbi, functionName: "requestWithdrawal", args: [shares, 10_000] });
  const r = await lp.client.waitForTransactionReceipt({ hash: h });
  const requestId = parseEventLogs({ abi: spokeAbi, logs: r.logs, eventName: "WithdrawalRequested" })[0].args.requestId;
  const started = Date.now();
  const hubLogs = (name: string) => watchLogs(ctx.lasna, { address: net.hub, event: ev(hubAbi, name), args: { lp: lp.account.address, requestId } }, lasnaFrom);
  const rejectedLogs = hubLogs("WithdrawalRejected");
  const waitingLogs = hubLogs("WithdrawalWaiting");
  const paidLogs = watchLogs(lp.client, { address: d.leg.spoke, event: ev(spokeAbi, "LpPaid"), args: { lp: lp.account.address, requestId } }, r.blockNumber);
  while (Date.now() - started < 120_000) {
    const [rejected, waiting, paid] = await Promise.all([rejectedLogs(), waitingLogs(), paidLogs()]);
    if (rejected.length) return "the hub rejected the LP withdrawal";
    if (waiting.length) return "the LP withdrawal is waiting for liquidity (committed to orders in flight; pause the bot)";
    if (paid.length) {
      withdrawn = (paid[0] as any).args.amount as bigint;
      log(`destination made short: LP withdrew ${Number(withdrawn) / 1e6} USDC from ${d.leg.key}`);
      return undefined;
    }
    await sleep(300);
  }
  return "LP withdrawal timed out";
}

async function putLiquidityBack(d: LegClients): Promise<{ hash: Hex; block: bigint } | undefined> {
  if (withdrawn === 0n) return undefined;
  const lp = legClients(d.leg, net.keys[1]);
  await ensureFunds(ctx, lp, withdrawn);
  const h = await lp.wallet.writeContract({ chain: null, account: lp.account, address: d.leg.spoke, abi: spokeAbi, functionName: "depositLiquidity", args: [withdrawn] });
  const r = await lp.client.waitForTransactionReceipt({ hash: h });
  log(`liquidity restored: ${Number(withdrawn) / 1e6} USDC back on ${d.leg.key}`);
  withdrawn = 0n;
  return { hash: h, block: r.blockNumber };
}

/** An order larger than what the destination now holds. */
async function shortOrderAmount(o: LegClients, d: LegClients): Promise<bigint | string> {
  const L = await liquidity(d);
  const amt = L + parseUnits("0.1", 6) > amount ? L + parseUnits("0.1", 6) : amount;
  await ensureFunds(ctx, o, amt);
  const have = await usdcBalance(o);
  if (have < amt) return `needs ${Number(amt) / 1e6} USDC on ${o.leg.key} (has ${Number(have) / 1e6})`;
  return amt;
}

async function expired(): Promise<PathResult> {
  const [o, d] = [ctx.base, ctx.uni];
  const meta = {
    id: "expired", title: "Destination short, deadline passes: expired and refunded",
    proves: "The destination is the single place that decides paid vs expired; an unpaid order is expired there and refunded in full on the origin, with no action from the user. (Set up by withdrawing LP liquidity from Unichain first; the next flow deposits it back.)",
  };
  const why = withdrawn === 0n ? await makeDestinationShort(d) : undefined;
  if (why) return { ...meta, entries: [], skipped: why };
  const amt = await shortOrderAmount(o, d);
  if (typeof amt === "string") return { ...meta, entries: [], skipped: amt };
  const minWindow = Number(await o.client.readContract({ address: o.leg.spoke, abi: spokeAbi, functionName: "minFillWindow" }));
  const op = await openOrder(ctx, o, d, amt, minWindow + 15);
  await waitLog(d, "Queued", { orderId: op.orderId }, op.destFrom, 120);
  log(`expired: queued, waiting for the ${minWindow + 15}s deadline`);
  await waitLog(o, "Refunded", { orderId: op.orderId }, op.originFrom, minWindow + 240);
  await waitHubStage(ctx, op.orderId, REFUNDED);
  return { ...meta, orderId: op.orderId, amount: Number(amt) / 1e6, entries: await orderTimeline(ctx, op.orderId, o, d, op) };
}

async function drained(): Promise<PathResult> {
  const [o, d] = [ctx.base, ctx.uni];
  const meta = {
    id: "drained", title: "Destination short, liquidity arrives: queued, then paid",
    proves: "A payout that cannot be covered waits in a FIFO queue and is paid in the same transaction that brings liquidity back.",
  };
  const why = withdrawn === 0n ? await makeDestinationShort(d) : undefined;
  if (why) return { ...meta, entries: [], skipped: why };
  const amt = await shortOrderAmount(o, d);
  if (typeof amt === "string") return { ...meta, entries: [], skipped: amt };
  const op = await openOrder(ctx, o, d, amt, 900);
  await waitLog(d, "Queued", { orderId: op.orderId }, op.destFrom, 120);
  const back = await putLiquidityBack(d);
  if (!back) throw new Error("nothing to deposit back");
  const out = await waitOutcome(d, op.orderId, op.destFrom, op.submitMs, 120);
  if (out.outcome !== "delivered") throw new Error(`drained order ${out.outcome}`);
  await waitLog(o, "Settled", { orderId: op.orderId }, op.originFrom, 180);
  await waitHubStage(ctx, op.orderId, SETTLED);
  const entries = await orderTimeline(ctx, op.orderId, o, d, op);
  entries.push(await entry(d, d.leg.key, "LiquidityDeposited: LP liquidity returns; the queue drains in this tx", back.hash, back.block, 6));
  entries.sort((a, b) => a.ts - b.ts || a.rank - b.rank);
  return { ...meta, orderId: op.orderId, amount: Number(amt) / 1e6, entries };
}

async function lpFlow(): Promise<PathResult> {
  const c = legClients(net.base, net.keys[1]);
  const amt = parseUnits(arg("lp-amount", "1"), 6);
  const chainId = BigInt(c.leg.chain.id);
  const finality = Number(await ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "finalityDelay" }));
  await ensureFunds(ctx, c, amt);
  const lasnaFrom = await ctx.lasna.getBlockNumber();
  const h1 = await c.wallet.writeContract({ chain: null, account: c.account, address: c.leg.spoke, abi: spokeAbi, functionName: "depositLiquidity", args: [amt] });
  const r1 = await c.client.waitForTransactionReceipt({ hash: h1 });
  const depositId = parseEventLogs({ abi: spokeAbi, logs: r1.logs, eventName: "LiquidityDeposited" })[0].args.depositId;
  const seen = (await waitHubLog("DepositSeen", { lp: c.account.address, depositId }, lasnaFrom, 120)) as any;
  log(`lp: deposit seen, confirmed after the ~${finality}s finality delay`);
  const minted = (await waitHubLog("SharesMinted", { lp: c.account.address, chainId }, lasnaFrom, finality + 240)) as any;
  const confirmed = await waitLog(c, "Confirmed", { key: toHex(depositId, { size: 32 }) }, r1.blockNumber, 120);
  const shares = minted.args.shares as bigint;

  // The fee shown now is the most this withdrawal may pay; above it, the hub returns the shares.
  const feeBps = await ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "withdrawalFeeBps", args: [chainId] });
  const h2 = await c.wallet.writeContract({ chain: null, account: c.account, address: c.leg.spoke, abi: spokeAbi, functionName: "requestWithdrawal", args: [shares, feeBps] });
  const r2 = await c.client.waitForTransactionReceipt({ hash: h2 });
  const requestId = parseEventLogs({ abi: spokeAbi, logs: r2.logs, eventName: "WithdrawalRequested" })[0].args.requestId;
  const approved = (await waitHubLog("WithdrawalApproved", { lp: c.account.address, requestId }, lasnaFrom, 120)) as any;
  const paid = await waitLog(c, "LpPaid", { lp: c.account.address, requestId }, r2.blockNumber, 120);
  const closed = (await waitHubLog("WithdrawalClosed", { lp: c.account.address, requestId }, lasnaFrom, 120)) as any;
  const fee = Number(approved.args.fee as bigint) / 1e6;

  const lasnaEntry = (l: any, label: string, rank: number) => entry({ client: ctx.lasna }, "lasna", label, l.transactionHash, l.blockNumber, rank);
  const entries = [
    await entry(c, "base", "LiquidityDeposited: LP deposits on Base Sepolia", h1, r1.blockNumber, 0),
    await lasnaEntry(seen, "hub: deposit seen, usable on Base at once, shares once it is confirmed", 1),
    await entry(c, "base", "Confirmed: after the finality delay, Base still holds the deposit", confirmed.transactionHash!, confirmed.blockNumber!, 2),
    await lasnaEntry(minted, `hub: shares minted (${Number(shares) / 1e6})`, 3),
    await entry(c, "base", "WithdrawalRequested: LP redeems those shares on Base Sepolia", h2, r2.blockNumber, 4),
    await lasnaEntry(approved, `hub: withdrawal approved against uncommitted liquidity, fee ${fee} USDC kept by the pool`, 5),
    await entry(c, "base", "LpPaid: LP paid on Base Sepolia", paid.transactionHash!, paid.blockNumber!, 6),
    await lasnaEntry(closed, "hub: withdrawal closed", 7),
  ].sort((a, b) => a.ts - b.ts || a.rank - b.rank);
  return {
    id: "lp", title: "Liquidity provider: deposit confirmed, shares on the hub, withdrawal",
    proves: "LP shares live on the hub, the only contract that sees the pool on both chains. A deposit becomes shares only once its chain confirms it after the finality delay, and a withdrawal pays the fee a transfer into that chain pays, which stays in the pool.",
    amount: Number(amt) / 1e6, entries,
  };
}

/**
 * A withdrawal on a chain without free liquidity waits in line on the hub. A transfer from that chain
 * is paid on the other, its escrow settles into this chain's pool, and the hub approves the waiting
 * withdrawal in the reaction to that settlement.
 */
async function lpWaitingFlow(): Promise<PathResult> {
  const [uni, base] = [ctx.uni, ctx.base];
  const meta = {
    id: "lpwait", title: "LP withdrawal waits for liquidity, paid the moment a transfer settles (Unichain Sepolia)",
    proves: "A withdrawal that the chain cannot cover is not refused: it waits in line on the hub, its shares still earning. When a transfer from Unichain settles its escrow into Unichain's pool, the hub approves the withdrawal in its reaction to that settlement, and the LP is paid one hop later.",
  };
  const why = withdrawn === 0n ? await makeDestinationShort(uni) : undefined;
  if (why) return { ...meta, entries: [], skipped: why };
  const lp = legClients(uni.leg, net.keys[1]);
  const chainId = BigInt(uni.leg.chain.id);
  const want = (await liquidity(uni)) + amountPicker("0.3-3").next(); // more than Unichain holds now, by a varied amount
  const [assets, total, mine] = await Promise.all([
    ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "totalAssets" }),
    ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "totalShares" }),
    ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "sharesOf", args: [lp.account.address] }),
  ]);
  if (assets === 0n) return { ...meta, entries: [], skipped: "the pool holds no confirmed assets" };
  const shares = (want * total) / assets + 1n;
  if (shares > mine) return { ...meta, entries: [], skipped: "the LP key holds too few shares" };
  const lasnaFrom = await ctx.lasna.getBlockNumber();
  // 1%, the most any fee can be: this flow shows the wait, not the fee limit
  const h1 = await lp.wallet.writeContract({ chain: null, account: lp.account, address: uni.leg.spoke, abi: spokeAbi, functionName: "requestWithdrawal", args: [shares, 100] });
  const r1 = await lp.client.waitForTransactionReceipt({ hash: h1 });
  const requestId = parseEventLogs({ abi: spokeAbi, logs: r1.logs, eventName: "WithdrawalRequested" })[0].args.requestId;
  const waiting = (await waitHubLog("WithdrawalWaiting", { lp: lp.account.address, chainId, requestId }, lasnaFrom, 120)) as any;
  log("lpwait: the withdrawal waits in line; a transfer from Unichain brings liquidity");

  const transfer = want + parseUnits("0.5", 6);
  await ensureFunds(ctx, uni, transfer);
  const op = await openOrder(ctx, uni, base, transfer, 900);
  const out = await waitOutcome(base, op.orderId, op.destFrom, op.submitMs, 180);
  if (out.outcome !== "delivered") throw new Error(`lpwait transfer ${out.outcome}`);
  const settled = await waitLog(uni, "Settled", { orderId: op.orderId }, op.originFrom, 180);
  const approved = (await waitHubLog("WithdrawalApproved", { lp: lp.account.address, requestId }, lasnaFrom, 180)) as any;
  const paid = await waitLog(lp, "LpPaid", { lp: lp.account.address, requestId }, r1.blockNumber, 180);
  const delivered = (await orderTimeline(ctx, op.orderId, uni, base, op)).find((e) => e.label.startsWith("Delivered"));

  const lasnaEntry = (l: any, label: string, rank: number) => entry({ client: ctx.lasna }, "lasna", label, l.transactionHash, l.blockNumber, rank);
  const settledEntry = await entry(uni, "uni", "Settled: a transfer's escrow joins Unichain's pool", settled.transactionHash!, settled.blockNumber!, 5);
  const paidEntry = await entry(lp, "uni", "LpPaid: the waiting LP is paid on Unichain Sepolia", paid.transactionHash!, paid.blockNumber!, 7);
  const entries = [
    await entry(lp, "uni", "WithdrawalRequested: LP asks to withdraw on Unichain, which is short", h1, r1.blockNumber, 0),
    await lasnaEntry(waiting, "hub: not enough free liquidity on Unichain; the withdrawal waits in line", 1),
    await entry(uni, "uni", "OrderOpened: a user sends from Unichain to Base", op.openTx, op.openBlock, 2),
    ...(delivered ? [delivered] : []),
    settledEntry,
    await lasnaEntry(approved, "hub reacts to the settlement: approves the waiting withdrawal", 6),
    paidEntry,
  ].sort((a, b) => a.ts - b.ts || a.rank - b.rank);
  return {
    ...meta, amount: Number(want) / 1e6, entries,
    measured: { label: "from the settlement that freed liquidity to the LP's payout", seconds: paidEntry.ts - settledEntry.ts },
  };
}

// ------------------------------------------------------------------------------ main

const FLOWS: Record<string, () => Promise<PathResult>> = {
  instant, delayed, solver: solverFlow, missed: missedFlow, expired, drained, lpwait: lpWaitingFlow, lp: lpFlow,
};

/**
 * Repeated lpwait runs as a benchmark: for each, the request, the settlement that freed liquidity and
 * the LP's payout, timed from the settlement's block to the payout's block (both on Unichain). An earlier
 * deployment's runs in the same file are kept as `earlierBatch`.
 */
function writeLpBenchmark(runs: PathResult[]) {
  const out = resolve(import.meta.dirname, "..", "results", `benchmark-lp-${net.name}.json`);
  const before = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : undefined;
  const step = (r: PathResult, prefix: string) => {
    const e = r.entries.find((x) => x.label.startsWith(prefix))!;
    return { chain: e.chain, tx: e.tx, ts: e.ts };
  };
  const rows = runs.map((r) => ({ requested: step(r, "WithdrawalRequested"), settled: step(r, "Settled"), paid: step(r, "LpPaid"), seconds: r.measured!.seconds }));
  const seconds = rows.map((x) => x.seconds).sort((a, b) => a - b);
  const median = seconds.length % 2 ? seconds[(seconds.length - 1) / 2] : (seconds[seconds.length / 2 - 1] + seconds[seconds.length / 2]) / 2;
  const file = {
    note: `${rows.length} LP withdrawals that each waited in line on a short Unichain Sepolia, on the hub ${net.hub}, recorded with npm run paths -- --only lpwait --repeat ${rows.length}. Each: the LP asks for more than Unichain holds free, the withdrawal waits on the hub, a transfer from Unichain settles its escrow into Unichain's pool, and the hub approves the withdrawal in its reaction to that settlement. Seconds are from the settlement's block to the LP's payout block, both on Unichain.`,
    hub: net.hub,
    summary: { count: rows.length, median, fastest: seconds[0], slowest: seconds[seconds.length - 1], seconds },
    runs: rows,
    ...(before && before.hub !== net.hub ? { earlierBatch: { note: before.note, summary: before.summary, runs: before.runs } } : before?.earlierBatch ? { earlierBatch: before.earlierBatch } : {}),
  };
  writeFileSync(out, JSON.stringify(file, null, 2) + "\n");
  log(`wrote ${out}: ${rows.length} runs, median ${median} s (${seconds[0]} to ${seconds[seconds.length - 1]} s)`);
}

async function main() {
  const hubOwner = await ctx.lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "owner" }) as Address;
  const isOwner = hubOwner.toLowerCase() === owner.address.toLowerCase();
  const results: PathResult[] = [];
  const lpRuns: PathResult[] = [];
  const lasnaStart = await ctx.lasna.getBlockNumber();
  for (const id of only) {
    const flow = FLOWS[id];
    if (!flow) throw new Error(`unknown flow ${id}`);
    if (!isOwner && (id === "delayed" || id === "solver" || id === "missed")) {
      results.push({ id, title: id, proves: "", entries: [], skipped: "needs the hub owner key" });
      continue;
    }
    for (let i = 1; i <= repeat; i++) {
      await assertHubCanReact(ctx); // a long batch stops on its own before the hub runs dry
      log(`running ${id}${repeat > 1 ? ` (${i} of ${repeat})` : ""}`);
      try {
        const r = await flow();
        results.push(r);
        log(`${id}: ${r.skipped ? `skipped (${r.skipped})` : `${r.entries.length} transactions${r.measured ? `, ${r.measured.seconds} s` : ""}`}`);
        if (id === "lpwait" && r.entries.length) lpRuns.push(r);
      } catch (e) {
        log(`${id} failed: ${(e as Error).message.split("\n")[0]}`);
        if (process.env.DEBUG) console.error(e);
        results.push({ id, title: id, proves: "", entries: [], skipped: `failed: ${(e as Error).message.split("\n")[0]}` });
      }
    }
  }
  if (lpRuns.length > 1) writeLpBenchmark(lpRuns);
  // Never leave the destination short, whatever happened above.
  if (withdrawn > 0n) await putLiquidityBack(ctx.uni);
  await recordRequotes(ctx, lasnaStart).catch((e) => log(`requotes not recorded: ${(e as Error).message.split("\n")[0]}`));
  const out = resolve(import.meta.dirname, "..", "results", `paths-${net.name}.json`);
  mkdirSync(resolve(out, ".."), { recursive: true });
  // A partial run (--only, or a flow that failed) keeps what earlier runs recorded.
  // ...for this hub. A file left by an earlier deployment is replaced, not merged into.
  const before = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : undefined;
  const previous: PathResult[] = before?.hub === net.hub ? (before.paths ?? []) : [];
  const merged = Object.keys(FLOWS)
    .map((id) => {
      // with --repeat, the run closest to the batch's median stands for the flow
      const runs = results.filter((r) => r.id === id && r.entries.length > 0);
      const mid = runs.map((r) => r.measured?.seconds ?? 0).sort((x, y) => x - y)[Math.floor(runs.length / 2)];
      const now = runs.find((r) => (r.measured?.seconds ?? 0) === mid) ?? results.find((r) => r.id === id);
      const before = previous.find((r) => r.id === id && r.entries.length > 0);
      return now && (now.entries.length > 0 || !before) ? now : before;
    })
    .filter((r): r is PathResult => !!r);
  writeFileSync(out, JSON.stringify({ network: net.name, generatedAt: new Date().toISOString(), hub: net.hub, paths: merged }, null, 2));
  log(`wrote ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
