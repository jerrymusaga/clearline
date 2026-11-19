import type { Flow } from "./recorded";

// Plain names for the recorded flows (harness/results/paths-testnet.json), in the order a reader
// meets them, with one sentence on what each shows.
export const FLOW_TEXT: Record<string, { name: string; shows: string }> = {
  instant: { name: "Paid at once", shows: "The hub reacted to the deposit and the destination paid from the pool. The escrow then joined the pool." },
  delayed: { name: "Held for finality", shows: "Over the instant limit, so the hub waited for the deposit to be final before paying." },
  solver: { name: "Filled by a solver", shows: "A solver paid the recipient with its own USDC and was repaid from the escrow on the origin." },
  drained: { name: "Queued, then paid", shows: "The destination was short of liquidity. The payout queued and was paid by the deposit that brought liquidity back." },
  expired: { name: "Expired, refunded", shows: "The destination could not pay before the deadline, so the order expired there and was refunded in full on the origin." },
  missed: { name: "Missed, announced again", shows: "The hub was out of funds when the order was opened and never saw it. Once funded, the order was announced again and paid." },
  lp: { name: "Liquidity in and out", shows: "A deposit minted shares on the hub; redeeming them was approved against free liquidity and paid out." },
};

export const FLOW_ORDER = ["instant", "delayed", "solver", "drained", "expired", "missed", "lp"];

/** Seconds from a flow's first transaction on Base or Unichain to its last. Lasna's steps are not
 *  timed: its clock runs up to a second apart from the L2s'. */
export const flowSeconds = (f: Flow): number => Math.max(0, ...f.steps.filter((s) => s.chain !== "lasna").map((s) => s.t));

/** Short link labels for a step, from the recorder's longer descriptions. */
export function stepLabel(label: string): string {
  const head = label.split(":")[0];
  if (label.startsWith("hub")) {
    if (/requests the payout|reacts: requests/.test(label)) return "Hub: pay";
    if (/finality delay over/.test(label)) return "Hub: hold over";
    if (/over the instant budget/.test(label)) return "Hub: hold";
    if (/releases the escrow/.test(label)) return "Hub: release escrow";
    if (/order closed/.test(label)) return "Hub: closed";
    if (/queued/.test(label)) return "Hub: noted queue";
    if (/deadline passed/.test(label)) return "Hub: expire";
    if (/refund/.test(label)) return "Hub: refund";
    if (/shares minted/.test(label)) return "Hub: shares";
    if (/withdrawal approved/.test(label)) return "Hub: approve";
    if (/withdrawal closed/.test(label)) return "Hub: closed";
    if (/sees the fill/.test(label)) return "Hub: repay solver";
    return "Hub";
  }
  if (label.startsWith("coverDebt")) return "Hub funded";
  if (label.startsWith("OrderOpened again")) return "Announced";
  const names: Record<string, string> = {
    OrderOpened: "Opened", Delivered: "Paid", Settled: "Settled", Queued: "Queued", Expired: "Expired", Refunded: "Refunded",
    LiquidityDeposited: "Deposited", WithdrawalRequested: "Withdrawal asked", LpPaid: "LP paid",
  };
  return names[head] ?? head;
}
