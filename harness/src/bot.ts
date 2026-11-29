/**
 * Traffic bot: keeps real orders flowing until judging, in both directions, and logs every loop.
 *
 *   npm run bot -- --network testnet --every 180 --amount 0.2
 *   npm run bot -- --network testnet --once        # a single order, for an external scheduler
 *   add --topup to refill spoke callback funds and the hub's lREACT from the bot's own wallet
 *
 * Its orders are our own test traffic. They prove the system stays live, not that anyone wants
 * it, and JUDGES.md labels them that way.
 *
 * Keep it running on a machine that does not sleep (a small VPS), e.g.:
 *   nohup npm run bot -- --network testnet --every 180 --topup > bot.log 2>&1 &
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createWalletClient, formatEther, http, parseEther, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hubAbi, payableAbi, spokeAbi } from "./abi.js";
import { amountPicker, arg, lasna as lasnaChain, LASNA_TIP, loadNetwork, sleep } from "./config.js";
import type { LegClients } from "./clients.js";
import { ensureFunds, makeCtx, measureOrder, usdcBalance } from "./measure.js";
import { COLUMNS } from "./report.js";

const SYSTEM: Address = "0x8888888888888888888888888888888888888888";

const net = loadNetwork();
const ctx = makeCtx(net);
const everyS = Number(arg("every", "180"));
const amounts = amountPicker(arg("amount", "0.2"));
const amount = amounts.max; // the most one order can need, for balance checks
const windowS = Number(arg("window", "600"));
const timeoutS = Number(arg("timeout", "120"));
const once = process.argv.includes("--once");
const topup = process.argv.includes("--topup");
const healthEvery = Number(arg("health-every", "10"));

const SPOKE_MIN = parseEther(process.env.BOT_SPOKE_MIN_ETH ?? "0.005");
const SPOKE_TOPUP = parseEther(process.env.BOT_SPOKE_TOPUP_ETH ?? "0.01");
const HUB_MIN = parseEther(process.env.BOT_HUB_MIN_REACT ?? "1");
const HUB_TOPUP = parseEther(process.env.BOT_HUB_TOPUP_REACT ?? "2");

const out = resolve(import.meta.dirname, "..", "results", `bot-${net.name}.csv`);
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

const lasnaWallet = createWalletClient({
  account: privateKeyToAccount(net.keys[0]),
  chain: { ...lasnaChain, rpcUrls: { default: { http: [net.lasnaRpc] } } },
  transport: http(net.lasnaRpc),
});

/** Check what keeps the loop alive: callback funds and debt on both spokes, lREACT and debt on the hub. */
async function health() {
  for (const c of [ctx.base, ctx.uni]) {
    const [eth, debt] = await Promise.all([
      c.client.getBalance({ address: c.leg.spoke }),
      c.client.readContract({ address: c.leg.callbackProxy, abi: payableAbi, functionName: "debt", args: [c.leg.spoke] }).catch(() => 0n),
    ]);
    const low = eth < SPOKE_MIN || debt > 0n;
    log(`health ${c.leg.key} spoke: ${formatEther(eth)} ETH, debt ${formatEther(debt)}${low ? "  <-- LOW" : ""}`);
    if (low && topup) {
      const h = await c.wallet.sendTransaction({ chain: null, account: c.account, to: c.leg.spoke, value: SPOKE_TOPUP + debt });
      await c.client.waitForTransactionReceipt({ hash: h });
      if (debt > 0n) {
        const h2 = await c.wallet.writeContract({ chain: null, account: c.account, address: c.leg.spoke, abi: spokeAbi, functionName: "coverDebt", ...LASNA_TIP });
        await c.client.waitForTransactionReceipt({ hash: h2 });
      }
      log(`topped up ${c.leg.key} spoke`);
    }
  }
  const [react, debt] = await Promise.all([
    ctx.lasna.getBalance({ address: net.hub }),
    ctx.lasna.readContract({ address: SYSTEM, abi: payableAbi, functionName: "debt", args: [net.hub] }).catch(() => 0n),
  ]);
  const low = react < HUB_MIN || debt > 0n;
  log(`health hub: ${formatEther(react)} lREACT, debt ${formatEther(debt)}${low ? "  <-- LOW" : ""}`);
  if (low && topup) {
    const h = await lasnaWallet.sendTransaction({ to: net.hub, value: HUB_TOPUP + debt, ...LASNA_TIP });
    await ctx.lasna.waitForTransactionReceipt({ hash: h });
    if (debt > 0n) {
      const h2 = await lasnaWallet.writeContract({ address: net.hub, abi: hubAbi, functionName: "coverDebt", ...LASNA_TIP });
      await ctx.lasna.waitForTransactionReceipt({ hash: h2 });
    }
    log("topped up hub");
  }
}

/** Alternate directions, but go wherever the bot still has USDC (its own orders recycle it). */
async function pick(n: number): Promise<[LegClients, LegClients] | undefined> {
  const preferred: [LegClients, LegClients] = n % 2 === 0 ? [ctx.base, ctx.uni] : [ctx.uni, ctx.base];
  for (const [o, d] of [preferred, [preferred[1], preferred[0]] as [LegClients, LegClients]]) {
    if ((await usdcBalance(o)) >= amount) return [o, d];
  }
  return undefined;
}

async function main() {
  mkdirSync(resolve(out, ".."), { recursive: true });
  if (!existsSync(out)) writeFileSync(out, COLUMNS.join(",") + "\n");
  log(`bot on ${net.name} as ${ctx.base.account.address}: ${amounts.label} every ${everyS}s${topup ? ", auto top-up on" : ""}`);
  if (net.mintable) {
    await ensureFunds(ctx, ctx.base, amount * 1000n);
    await ensureFunds(ctx, ctx.uni, amount * 1000n);
  } else {
    for (const c of [ctx.base, ctx.uni]) await ensureFunds(ctx, c, amount); // approvals only
  }
  await health();

  for (let n = 0; ; n++) {
    try {
      const dir = await pick(n);
      if (!dir) {
        log("no USDC left on either chain for the bot; top up its wallet");
      } else {
        const row = await measureOrder(ctx, n, dir[0], dir[1], amounts.next(), windowS, timeoutS);
        appendFileSync(out, COLUMNS.map((c) => String(row[c])).join(",") + "\n");
        log(`#${n} ${row.direction} ${row.outcome} | user-felt ${row.userFeltMs} ms | chain ${row.chainLoopS}s | ${row.openTx}`);
      }
      if ((n + 1) % healthEvery === 0) await health();
    } catch (e) {
      log("cycle failed:", (e as Error).message.split("\n")[0]);
    }
    if (once) break;
    await sleep(everyS * 1000);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
