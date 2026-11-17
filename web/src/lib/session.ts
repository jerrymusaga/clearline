"use client";

import { useSyncExternalStore } from "react";
import { LEGS, type LegKey } from "./config";
import { refreshRoute } from "./route";
import { announceTransfer, explain, loadTransfers, saveTransfer, sendTransfer, SendError, watchTransfer, type SendPhase, type Transfer } from "./transfer";
import { connect, switchTo, walletClient } from "./wallet";

// The visitor's own transfer, shared by every component that shows it (the send lane, the clock,
// the send screen). One transfer is followed at a time; finished ones are kept in localStorage.

export type Session = {
  /** idle: nothing in hand. connecting..waiting: sending. running: included, being followed. done: finished. */
  phase: "idle" | "connecting" | SendPhase | "running" | "done";
  transfer?: Transfer;
  error?: SendError;
  /** Announcing a missed transfer again. */
  announcing?: boolean;
};

const IDLE: Session = { phase: "idle" };
let session: Session = IDLE;
let stop: (() => void) | undefined;
let resumed = false;
const listeners = new Set<() => void>();

function set(next: Session) {
  session = next;
  listeners.forEach((notify) => notify());
}

function follow(transfer: Transfer) {
  stop?.();
  set({ phase: transfer.done ? "done" : "running", transfer });
  if (transfer.done) return;
  stop = watchTransfer(transfer, (next) => {
    saveTransfer(next);
    set({ ...session, phase: next.done ? "done" : "running", transfer: next });
    if (next.done) void refreshRoute();
  });
}

/** Pick up a transfer this browser sent that has not finished, for example after a reload. */
function resume() {
  if (resumed || typeof window === "undefined") return;
  resumed = true;
  const latest = loadTransfers()[0];
  const deadline = latest ? Number(latest.order.fillDeadline) * 1000 : 0;
  if (latest && !latest.done && Date.now() < deadline + 15 * 60_000) follow(latest);
}

/** Connect if needed, then send `amount` from `from` and follow the transfer. */
export async function send(from: LegKey, amount: bigint, minAmountOut: bigint): Promise<void> {
  const leg = LEGS[from];
  try {
    set({ phase: "connecting" });
    if (!(await connect())) {
      set(IDLE);
      return;
    }
    await switchTo(leg);
    const wallet = await walletClient(leg);
    const transfer = await sendTransfer(wallet, { from, amount, minAmountOut }, (phase) => set({ phase }));
    saveTransfer(transfer);
    follow(transfer);
  } catch (error) {
    set({ phase: "idle", error: explain(error, from) });
  }
}

/** Emit the order again on its origin, for a hub that missed it. */
export async function announce(): Promise<void> {
  const transfer = session.transfer;
  if (!transfer) return;
  const leg = LEGS[transfer.from];
  try {
    set({ ...session, announcing: true, error: undefined });
    if (!(await connect())) return set({ ...session, announcing: false });
    await switchTo(leg);
    await announceTransfer(await walletClient(leg), transfer);
    const next = { ...transfer, missed: false, announcedAt: Math.floor(Date.now() / 1000) };
    saveTransfer(next);
    follow(next);
  } catch (error) {
    set({ ...session, announcing: false, error: explain(error, transfer.from) });
  }
}

/** Put the finished or failed transfer away and return to the empty form. */
export function clear() {
  stop?.();
  set(IDLE);
}

export function dismissError() {
  set({ ...session, error: undefined });
}

export function useSession(): Session {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      resume();
      return () => listeners.delete(notify);
    },
    () => session,
    () => IDLE,
  );
}
