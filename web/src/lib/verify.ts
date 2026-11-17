import { parseEventLogs, type Hex, type PublicClient } from "viem";
import { hubAbi, spokeAbi } from "./abi";
import { clients, lasnaClient } from "./clients";
import { HUB, LEGS, originOf, other } from "./config";
import type { TimedTransfer } from "./recorded";

// Checks a recorded transfer against the chains themselves, from the visitor's browser: the three
// transactions exist and succeeded, each carries this order, and the payout's block is the recorded
// number of seconds after the order's block. Nothing here trusts recorded.json beyond the hashes.

export type Verdict = { orderId: string; ok: boolean; seconds?: number; problem?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Public RPCs drop requests under load; try a few times before calling it a failure. */
async function retry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= tries) throw error;
      await sleep(400 * attempt);
    }
  }
}

async function receipt(client: PublicClient, hash: string) {
  return retry(() => client.getTransactionReceipt({ hash: hash as Hex }));
}

export async function verifyTransfer(t: TimedTransfer): Promise<Verdict> {
  const from = originOf(t.direction);
  const to = other(from);
  const fail = (problem: string): Verdict => ({ orderId: t.orderId, ok: false, problem });
  try {
    const [opened, paid, reacted] = await Promise.all([
      receipt(clients[from], t.openTx),
      receipt(clients[to], t.payTx),
      t.hubTx ? receipt(lasnaClient, t.hubTx) : Promise.resolve(undefined),
    ]);
    if (opened.status !== "success" || paid.status !== "success") return fail("a transaction did not succeed");

    const order = parseEventLogs({ abi: spokeAbi, logs: opened.logs, eventName: "OrderOpened" }).find(
      (l) => l.address.toLowerCase() === LEGS[from].spoke.toLowerCase() && l.args.orderId === t.orderId,
    );
    if (!order) return fail(`the opening transaction on ${LEGS[from].name} carries no such order`);
    const delivered = parseEventLogs({ abi: spokeAbi, logs: paid.logs, eventName: "Delivered" }).find(
      (l) => l.address.toLowerCase() === LEGS[to].spoke.toLowerCase() && l.args.orderId === t.orderId,
    );
    if (!delivered) return fail(`the payout on ${LEGS[to].name} is not for this order`);
    if (reacted) {
      const stage = parseEventLogs({ abi: hubAbi, logs: reacted.logs, eventName: "StageChanged" }).find(
        (l) => l.address.toLowerCase() === HUB.toLowerCase() && l.args.orderId === t.orderId,
      );
      if (!stage) return fail("the hub's reaction is not for this order");
    }

    const [b0, b1] = await Promise.all([
      retry(() => clients[from].getBlock({ blockNumber: opened.blockNumber })),
      retry(() => clients[to].getBlock({ blockNumber: paid.blockNumber })),
    ]);
    const seconds = Number(b1.timestamp - b0.timestamp);
    if (seconds !== t.seconds) return { orderId: t.orderId, ok: false, seconds, problem: `the chains say ${seconds} s, the record says ${t.seconds} s` };
    return { orderId: t.orderId, ok: true, seconds };
  } catch {
    return fail("the chains could not be reached for this one; try again");
  }
}

/** Check every transfer, a few at a time, reporting each verdict as it lands. */
export async function verifyAll(all: TimedTransfer[], onVerdict: (v: Verdict) => void, concurrency = 3): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < all.length) {
      const t = all[next++];
      onVerdict(await verifyTransfer(t));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}
