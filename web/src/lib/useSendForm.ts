"use client";

import { useState } from "react";
import { LEGS, direction, other, type LegKey } from "./config";
import { formatUsdc, parseUsdc } from "./format";
import { useRoute } from "./route";
import { send, useSession } from "./session";
import { quote, type Quote } from "./transfer";
import { useWallet } from "./wallet";

const BUTTON: Record<string, string> = {
  idle: "Send",
  connecting: "Connecting",
  checking: "Checking",
  approving: "Approve in wallet",
  confirming: "Confirm in wallet",
  waiting: "Sending",
};

/** Everything a send form needs: the fields, the live quote, and what will happen, in words. */
export function useSendForm(initialAmount = "1") {
  const route = useRoute();
  const session = useSession();
  const wallet = useWallet();
  const connected = wallet.status === "connected";
  const [text, setText] = useState(initialAmount);
  const [from, setFrom] = useState<LegKey>("base");
  const to = other(from);

  const amount = parseUsdc(text);
  const state = route.state;
  const dir = state?.directions[direction(from)];
  const q: Quote | undefined = amount !== undefined && dir ? quote(dir, amount) : undefined;
  const busy = !["idle", "running", "done"].includes(session.phase);
  const closed = state?.status === "closed";
  const canSend = connected && Boolean(q) && !q?.blocked && !closed && !busy;

  // What will happen, before anything is signed: the amount, and whether it will be instant.
  let outcome: string;
  let detail: string | undefined;
  if (!state) outcome = route.error ?? "Reading the route from the chains.";
  else if (closed) outcome = state.reason;
  else if (amount === undefined) outcome = "Enter an amount of USDC.";
  else if (!q || !dir) outcome = "Reading the route from the chains.";
  else if (q.blocked) outcome = q.blocked;
  else {
    outcome = `Receive ${formatUsdc(q.amountOut)} USDC`;
    // The most that arrives in seconds right now: the instant limit, or what the destination holds free.
    const instantUpTo = dir.instantBudget < dir.freeLiquidity ? dir.instantBudget : dir.freeLiquidity;
    if (q.queues) {
      detail = `${LEGS[to].name} holds ${formatUsdc(dir.freeLiquidity)} USDC free, so this would queue until liquidity returns, or refund in full.`;
    } else if (q.mode === "held") {
      detail = dir.halted
        ? `Transfers from ${LEGS[from].name} are held about ${state.finalityDelay} s before payout.`
        : `Over the instant limit: held about ${state.finalityDelay} s, then paid.`;
    } else {
      detail = `Instant up to ${formatUsdc(instantUpTo)} USDC.`;
    }
  }

  return {
    text,
    setText,
    from,
    to,
    flip: () => setFrom(to),
    amount,
    quote: q,
    feeBps: dir?.feeBps,
    outcome,
    detail,
    canSend,
    connected,
    busy,
    button: BUTTON[session.phase] ?? "Send",
    submit: () => {
      if (canSend && amount !== undefined && q) void send(from, amount, q.amountOut);
    },
    session,
    route,
  };
}
