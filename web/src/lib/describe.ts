import { LEGS, txUrl, type LegKey } from "./config";
import { formatUsdc, plural } from "./format";
import type { Transfer } from "./transfer";

// A transfer's state in words. One sentence for where it is, and the transactions behind it.

export type Described = {
  /** done: paid. going: on its way. waiting: slower than usual, for a stated reason. stopped: needs someone to act. back: refunded. */
  tone: "done" | "going" | "waiting" | "stopped" | "back";
  /** A few words. */
  headline: string;
  /** What is happening and what happens next. */
  sentence: string;
};

export function describeTransfer(t: Transfer, nowSeconds: number): Described {
  const origin = LEGS[t.from].name;
  const destination = LEGS[t.to].name;
  const out = formatUsdc(t.order.amountOut);
  // Time left before an unpaid transfer is refunded, in words: "in 8 minutes", "in 40 seconds".
  const left = Math.max(0, Number(t.order.fillDeadline) - nowSeconds);
  const deadline = left >= 90 ? `in ${plural(Math.round(left / 60), "minute")}` : `in ${plural(left, "second")}`;

  if (t.paid) {
    const by = t.paid.bySolver ? "from a solver" : "from the pool";
    const held = t.heldUntil ? "Held for finality, then " : "";
    return {
      tone: "done",
      headline: `Paid in ${t.paid.seconds} s`,
      sentence: `${held}${out} USDC arrived on ${destination} ${by}.`,
    };
  }
  if (t.refunded) {
    return { tone: "back", headline: "Refunded", sentence: `Not paid before its deadline. ${formatUsdc(t.order.amount)} USDC was refunded in full on ${origin}.` };
  }
  if (t.expiredTx || t.stage === "Refunding" || t.stage === "Refunded") {
    return { tone: "waiting", headline: "Expired", sentence: `Not paid before its deadline. Your refund of ${formatUsdc(t.order.amount)} USDC is on its way to ${origin}.` };
  }
  if (t.missed) {
    return {
      tone: "stopped",
      headline: "The hub missed this",
      sentence: `The hub is out of funds and has not seen this transfer. Your USDC is safe in the ${origin} vault. Once the hub is funded, announce the transfer again and it will be paid, or refunded if its deadline has passed.`,
    };
  }
  if (t.queuedTx || t.stage === "Queued") {
    return {
      tone: "waiting",
      headline: "Queued",
      sentence: `${destination} is short of liquidity, so your payout is queued and pays as soon as liquidity returns. If it has not ${deadline}, you are refunded in full on ${origin}.`,
    };
  }
  if (t.stage === "Delayed") {
    const left = t.heldUntil ? Math.max(0, t.heldUntil - nowSeconds) : undefined;
    return {
      tone: "waiting",
      headline: "Held for finality",
      sentence: `Over the instant limit, so the hub waits for your deposit to be final before paying${left !== undefined ? `: about ${left} s to go` : ""}. A solver may pay it sooner.`,
    };
  }
  if (t.stage === "None") return { tone: "going", headline: "Opened", sentence: `Escrowed on ${origin}. Waiting for the hub on Reactive to react.` };
  return { tone: "going", headline: "Hub reacted", sentence: `The hub has told ${destination} to pay you.` };
}

/** The transactions behind a transfer, in the order they happened. */
export function transferLinks(t: Transfer): { label: string; href: string }[] {
  const link = (label: string, chain: LegKey | "lasna", hash?: string) => (hash ? [{ label, href: txUrl(chain, hash) }] : []);
  return [
    ...link("Opened", t.from, t.openTx),
    ...link("Hub reacted", "lasna", t.hubTx),
    ...link("Queued", t.to, t.queuedTx),
    ...link("Paid", t.to, t.paid?.tx),
    ...link("Expired", t.to, t.expiredTx),
    ...link("Settled", t.from, t.settledTx),
    ...link("Refunded", t.from, t.refunded?.tx),
  ];
}
