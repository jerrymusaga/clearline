/**
 * Run many timed transfers on testnet in batches, keeping the hub funded, then regenerate every
 * document and the web app's data from the new evidence.
 *
 *   npm run campaign -- --orders 100                 both directions, 0.5 USDC each, 10 per batch
 *   npm run campaign -- --orders 60 --batch 20 --amount 0.5 --hub-min 0.5 --hub-topup 1
 *
 * Before each batch it checks, and stops cleanly instead of failing half-way:
 *   - the hub: in debt it reacts to nothing (and misses what it does not see), so a batch only starts
 *     with the hub out of debt and holding enough lREACT for the whole batch. It tops the hub up from
 *     the deploy wallet when it can.
 *   - the wallet: enough USDC on both chains for the batch (transfers alternate direction, so the
 *     USDC mostly comes back), and gas on both chains.
 * Every batch is a normal `npm run latency` run, so its rows land in results/ like any other.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { createWalletClient, formatEther, formatUnits, http, parseEther, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { erc20Abi, hubAbi, payableAbi } from "./abi.js";
import { amountPicker, arg, lasna as lasnaChain, LASNA_TIP, loadNetwork } from "./config.js";
import { makeCtx } from "./measure.js";

const SYSTEM = "0x8888888888888888888888888888888888888888" as const;
/** What one transfer cost the hub in reactions, measured over the timed runs, with a margin. */
const PER_ORDER = parseEther("0.12");

const net = loadNetwork(arg("network", "testnet"));
const ctx = makeCtx(net);
const orders = Number(arg("orders", "100"));
const batch = Number(arg("batch", "10"));
const amountText = arg("amount", "0.5");
const amount = amountPicker(amountText).max; // the most one order can need
const hubMin = parseEther(arg("hub-min", "0.3"));
const hubTopup = parseEther(arg("hub-topup", "1"));
const walletReserve = parseEther(arg("wallet-reserve", "0.02")); // lREACT kept back for the wallet's own gas

const owner = privateKeyToAccount(net.keys[0]);
const lasnaWallet = createWalletClient({
  account: owner,
  chain: { ...lasnaChain, rpcUrls: { default: { http: [net.lasnaRpc] } } },
  transport: http(net.lasnaRpc),
});
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** Make sure the hub can pay for `count` transfers. Returns a reason to stop, or undefined. */
async function fundHub(count: number): Promise<string | undefined> {
  const need = PER_ORDER * BigInt(count) + hubMin;
  for (let attempt = 0; attempt < 3; attempt++) {
    const [hub, debt, wallet] = await Promise.all([
      ctx.lasna.getBalance({ address: net.hub }),
      ctx.lasna.readContract({ address: SYSTEM, abi: payableAbi, functionName: "debt", args: [net.hub] }).catch(() => 0n),
      ctx.lasna.getBalance({ address: owner.address }),
    ]);
    if (debt === 0n && hub >= need) {
      log(`hub ${formatEther(hub)} lREACT, enough for ${count} transfers`);
      return undefined;
    }
    const short = (hub >= need ? 0n : need - hub) + debt;
    const send = short > hubTopup ? short : hubTopup;
    if (wallet < send + walletReserve) {
      return `the hub holds ${formatEther(hub)} lREACT${debt > 0n ? ` and owes ${formatEther(debt)}` : ""}, and the wallet's ${formatEther(wallet)} lREACT cannot cover ${count} more transfers. Fund the deploy wallet (see the lREACT notes in README) and run again.`;
    }
    log(`topping up the hub with ${formatEther(send)} lREACT`);
    const h = await lasnaWallet.sendTransaction({ to: net.hub, value: send, ...LASNA_TIP });
    await ctx.lasna.waitForTransactionReceipt({ hash: h });
    if (debt > 0n) {
      const h2 = await lasnaWallet.writeContract({ address: net.hub, abi: hubAbi, functionName: "coverDebt", ...LASNA_TIP });
      await ctx.lasna.waitForTransactionReceipt({ hash: h2 });
    }
  }
  return "could not fund the hub after three attempts";
}

/** Enough USDC and gas on both chains for a batch. Returns a reason to stop, or undefined. */
async function checkWallet(count: number): Promise<string | undefined> {
  // Transfers alternate direction, so each side sends about half of them and receives the rest back.
  const need = amount * BigInt(Math.ceil(count / 2) + 1);
  for (const c of [ctx.base, ctx.uni]) {
    const [usdc, gas, gasPrice] = await Promise.all([
      c.client.readContract({ address: c.leg.token, abi: erc20Abi, functionName: "balanceOf", args: [c.account.address] }),
      c.client.getBalance({ address: c.account.address }),
      c.client.getGasPrice(),
    ]);
    if (usdc < need) return `the wallet holds ${formatUnits(usdc, 6)} USDC on ${c.leg.chain.name}; a batch of ${count} needs about ${formatUnits(need, 6)}.`;
    // Up to two transactions per transfer at about 300k gas, with a fourfold margin for price moves.
    const gasNeed = gasPrice * 300_000n * 2n * BigInt(count) * 4n;
    if (gas < gasNeed) return `the wallet has ${formatEther(gas)} ETH for gas on ${c.leg.chain.name}; a batch needs about ${formatEther(gasNeed)}.`;
  }
  return undefined;
}

function run(script: string, args: string[]): boolean {
  const result = spawnSync("npx", ["tsx", script, ...args], { cwd: resolve(import.meta.dirname, ".."), stdio: "inherit" });
  return result.status === 0;
}

let done = 0;
let stopped: string | undefined;
while (done < orders) {
  const count = Math.min(batch, orders - done);
  stopped = (await fundHub(count)) ?? (await checkWallet(count));
  if (stopped) break;
  log(`batch: ${count} transfers (${done} of ${orders} done)`);
  if (!run("src/latency.ts", ["--network", net.name, "--count", String(count), "--amount", amountText])) {
    stopped = "a batch failed; its rows so far are saved. Check the output above, then run again.";
    break;
  }
  done += count;
}

log(stopped ? `stopped after ${done} transfers: ${stopped}` : `all ${done} transfers done`);
if (done > 0) {
  log("regenerating the summary, JUDGES.md, the write-up and the web app's data");
  const csvs = (await import("node:fs")).readdirSync(resolve(import.meta.dirname, "..", "results")).filter((f) => f.startsWith(`latency-${net.name}-`) && f.endsWith(".csv"));
  run("src/report.ts", csvs.map((f) => `results/${f}`));
  run("src/judges.ts", ["--network", net.name]);
  const data = spawnSync("node", ["scripts/data.mjs"], { cwd: resolve(import.meta.dirname, "..", "..", "web"), stdio: "inherit" });
  if (data.status !== 0) log("web data was not regenerated: run `npm run data` in web/");
  log("review the changes with git diff, then commit them");
}
process.exitCode = stopped && done === 0 ? 1 : 0;
