/**
 * Tell the hub again about an order or an LP deposit it missed.
 *
 *   npm run announce -- --network testnet --tx <hash of the open or deposit transaction> [--chain base|uni]
 *
 * Reactive Network delivers nothing to a contract in debt, and does not deliver what it missed once
 * the debt is paid. The hub learns of an order, and of an LP deposit, from one event each, so the
 * vault lets anyone emit that event again: announce(order) and announceDeposit(id). The hub ignores
 * an order it already tracks and credits each deposit once, so a needless announcement is harmless.
 */
import { formatEther, parseEventLogs, type Address, type Hex } from "viem";
import { hubAbi, payableAbi, spokeAbi, STAGES } from "./abi.js";
import { arg, loadNetwork } from "./config.js";
import { makeCtx } from "./measure.js";

const SYSTEM: Address = "0x8888888888888888888888888888888888888888";
const ctx = makeCtx(loadNetwork());
const tx = arg("tx", "") as Hex;
if (!tx) throw new Error("--tx <hash of the open or deposit transaction> is required");
const chain = arg("chain", "");
const legs = chain ? [chain === "base" ? ctx.base : ctx.uni] : [ctx.base, ctx.uni];

const owed = await ctx.lasna.readContract({ address: SYSTEM, abi: payableAbi, functionName: "debt", args: [ctx.net.hub] }).catch(() => 0n);
if (owed > 0n) {
  throw new Error(`the hub owes ${formatEther(owed)} REACT, so an announcement now would be lost too: fund it and call coverDebt() first`);
}

let found = false;
for (const c of legs) {
  const receipt = await c.client.getTransactionReceipt({ hash: tx }).catch(() => undefined);
  if (!receipt) continue;
  found = true;
  const logs = receipt.logs.filter((l) => l.address.toLowerCase() === c.leg.spoke.toLowerCase());
  const send = async (functionName: "announce" | "announceDeposit", args: readonly unknown[]) => {
    const h = await c.wallet.writeContract({ chain: null, account: c.account, address: c.leg.spoke, abi: spokeAbi, functionName, args } as any);
    await c.client.waitForTransactionReceipt({ hash: h });
    return h;
  };
  for (const opened of parseEventLogs({ abi: spokeAbi, logs, eventName: "OrderOpened" })) {
    const stage = Number(await ctx.lasna.readContract({ address: ctx.net.hub, abi: hubAbi, functionName: "stageOf", args: [opened.args.orderId] }));
    if (stage !== 0) {
      console.log(`order ${opened.args.orderId}: the hub already tracks it (${STAGES[stage]}), nothing to do`);
      continue;
    }
    console.log(`order ${opened.args.orderId}: announced in ${await send("announce", [opened.args.order])}`);
  }
  for (const deposited of parseEventLogs({ abi: spokeAbi, logs, eventName: "LiquidityDeposited" })) {
    const id = deposited.args.depositId;
    const credited = await ctx.lasna.readContract({ address: ctx.net.hub, abi: hubAbi, functionName: "depositCredited", args: [BigInt(c.leg.chain.id), id] });
    if (credited) {
      console.log(`deposit ${id} on ${c.leg.key}: the hub has already seen it, nothing to do`);
      continue;
    }
    console.log(`deposit ${id} on ${c.leg.key}: announced in ${await send("announceDeposit", [id])}`);
  }
  if (logs.length === 0) console.log(`${tx} on ${c.leg.key} has no events from the vault`);
}
if (!found) throw new Error(`transaction ${tx} not found on ${legs.map((c) => c.leg.key).join(" or ")}`);
