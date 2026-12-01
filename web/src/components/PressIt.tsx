"use client";

import { useEffect, useRef, useState } from "react";
import { LEGS } from "@/lib/config";
import { describeTransfer, transferLinks } from "@/lib/describe";
import { watchTransfer, type Transfer } from "@/lib/transfer";
import { External } from "./Icons";
import styles from "./PressIt.module.css";

/** The JSON the route sends has bigints as strings; the watcher needs them back as bigints. */
function revive(t: Transfer): Transfer {
  const big = (v: unknown) => BigInt(v as string);
  const o = t.order;
  return {
    ...t,
    order: { ...o, originChainId: big(o.originChainId), dstChainId: big(o.dstChainId), nonce: big(o.nonce), amount: big(o.amount), amountOut: big(o.amountOut), fillDeadline: big(o.fillDeadline) },
    openBlock: big(t.openBlock),
    destFrom: big(t.destFrom),
    lasnaFrom: big(t.lasnaFrom),
  };
}

/**
 * "Send one for me": no wallet needed. A server function sends a small transfer from a demo wallet;
 * this page then reads every step from the chains itself, with a clock from the deposit's block.
 */
export function PressIt() {
  const [transfer, setTransfer] = useState<Transfer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [shared, setShared] = useState(false);
  const [now, setNow] = useState(0);
  const watching = useRef<string | undefined>(undefined);
  // shown only where live runs are set up (the server holds a demo wallet's key)
  const [ready, setReady] = useState(false);
  useEffect(() => {
    fetch("/api/demo")
      .then((r) => r.json())
      .then((b: { ready?: boolean }) => setReady(!!b.ready))
      .catch(() => setReady(false));
  }, []);

  // follow the run on the chains, once per order
  const orderId = transfer?.orderId;
  useEffect(() => {
    if (!transfer || watching.current === transfer.orderId) return;
    watching.current = transfer.orderId;
    return watchTransfer(transfer, setTransfer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  // a running clock until it is paid
  const paid = transfer?.paid;
  useEffect(() => {
    if (!transfer || paid) return;
    setNow(Date.now() / 1000);
    const id = setInterval(() => setNow(Date.now() / 1000), 100);
    return () => clearInterval(id);
  }, [transfer, paid]);

  const press = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch("/api/demo", { method: "POST" });
      const body = (await res.json()) as { transfer?: Transfer; shared?: boolean; error?: string };
      if (!res.ok || !body.transfer) throw new Error(body.error ?? "The run could not start.");
      watching.current = undefined;
      setShared(!!body.shared);
      setTransfer(revive(body.transfer));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!ready) return null;
  const waited = transfer ? Math.max(0, now - transfer.openTs) : 0;
  const told = transfer ? describeTransfer(transfer, Math.floor(now || Date.now() / 1000)) : undefined;

  return (
    <section className={styles.band} aria-labelledby="press-title">
      <div className={`wrap ${styles.row}`}>
        <div className={styles.copy}>
          <h2 id="press-title" className="track-voice">
            Press it yourself
          </h2>
          <p>
            No wallet needed. Clearline sends 0.50 USDC from one chain to the other, and you watch it land: every step read from the chains
            by your browser.
          </p>
        </div>
        <button type="button" className={styles.go} onClick={() => void press()} disabled={busy || (!!transfer && !transfer.done && !transfer.paid)}>
          {busy ? "Sending" : transfer && !transfer.paid && !transfer.done ? "Running" : transfer ? "Send another" : "Send one for me"}
        </button>
      </div>
      {error ? (
        <div className="wrap">
          <p className={styles.note} role="alert">
            {error}
          </p>
        </div>
      ) : null}
      {transfer ? (
        <div className={`wrap ${styles.run}`} aria-live="polite">
          <p className={styles.clock}>
            <b>{paid ? `${paid.seconds} s` : `${waited.toFixed(1)} s`}</b>
            <span>
              {paid
                ? `Paid on ${LEGS[transfer.to].name}, ${paid.seconds} s after the deposit's block on ${LEGS[transfer.from].name}.`
                : `${LEGS[transfer.from].name} to ${LEGS[transfer.to].name}: waiting for the payment.`}
            </span>
          </p>
          {shared ? <p className={styles.note}>A run was already under way, so you are watching that one.</p> : null}
          {told ? (
            <p className={styles.told}>
              <strong>{told.headline}.</strong> {told.sentence}
            </p>
          ) : null}
          <ul className={styles.links}>
            {transferLinks(transfer).map((l) => (
              <li key={l.label}>
                <a href={l.href} target="_blank" rel="noreferrer">
                  {l.label} <External size={14} />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
