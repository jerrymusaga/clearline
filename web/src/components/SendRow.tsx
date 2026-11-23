"use client";

import { useEffect, useRef, useState } from "react";
import { LEGS } from "@/lib/config";
import { describeTransfer, transferLinks } from "@/lib/describe";
import { bpsPercent } from "@/lib/format";
import { announce, clear, dismissError, type Session } from "@/lib/session";
import { useWallet } from "@/lib/wallet";
import { ConnectButton } from "./ConnectButton";
import type { Transfer } from "@/lib/transfer";
import { useSendForm } from "@/lib/useSendForm";
import { Alert, ArrowRight, External, Swap } from "./Icons";
import styles from "./SendRow.module.css";
import track from "./track/track.module.css";

/** The send form as one row in a lane. While a transfer is in flight, the lane shows that instead.
 *  `aside` sits beside Send, at its height: the other action the lane offers. */
export function SendRow({ id, aside, bar = true }: { id: string; aside?: React.ReactNode; bar?: boolean }) {
  const form = useSendForm();
  const wallet = useWallet();
  const { session } = form;

  if (session.transfer) return <MyRun session={session} bar={bar} />;

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        form.submit();
      }}
    >
      <label className={`${styles.box} ${styles.amount}`}>
        <span className="visually-hidden">Amount in USDC</span>
        <input
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={form.text}
          onChange={(event) => form.setText(event.target.value)}
          aria-describedby={`${id}-outcome`}
          disabled={form.busy}
        />
        <span aria-hidden="true">USDC</span>
      </label>
      <span className={`${styles.box} ${styles.route}`}>
        <span>{LEGS[form.from].name}</span>
        <ArrowRight />
        <span>{LEGS[form.to].name}</span>
      </span>
      <button type="button" className={`${styles.box} ${styles.swap}`} onClick={form.flip} disabled={form.busy} title="Swap the direction">
        <Swap />
        <span className="visually-hidden">Swap the direction</span>
      </button>
      <p className={styles.outcome} id={`${id}-outcome`} role="status">
        {form.outcome}
        {form.quote && !form.quote.blocked && form.feeBps !== undefined ? ` after a ${bpsPercent(form.feeBps)} fee.` : null}
        {form.detail ? <small>{form.detail}</small> : null}
        {wallet.error && !form.connected ? <small>{wallet.error}</small> : null}
      </p>
      {aside}
      {form.connected ? (
        <button type="submit" className={styles.send} disabled={!form.canSend} data-busy={form.busy}>
          {form.button}
        </button>
      ) : (
        <ConnectButton className={`${styles.send} ${styles.connect}`} />
      )}
      {session.error ? (
        <p className={styles.problem} role="alert">
          <Alert />
          <span>
            {session.error.message}{" "}
            {session.error.recovery ? (
              <a href={session.error.recovery.href} target="_blank" rel="noreferrer">
                {session.error.recovery.label}
              </a>
            ) : null}
          </span>
          <button type="button" onClick={dismissError}>
            Dismiss
          </button>
        </p>
      ) : null}
    </form>
  );
}

/** Seconds across the course the lanes share (the hero's time ruler). */
const COURSE = 20;

/** How long before a missed transfer can be announced again (the vault enforces this). */
const ANNOUNCE_COOLDOWN = 60;

/** The visitor's own transfer, drawn on the same time scale as every other lane. Without `bar`, only
 *  what happened and its links: the lanes above draw the run. */
export function MyRun({ session, bar = true }: { session: Session; bar?: boolean }) {
  const transfer = session.transfer as Transfer;
  const wallet = useWallet();
  const connected = wallet.status === "connected";
  const run = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  // Until the payout is found the bar waits at zero; then it is drawn at real speed from the two
  // blocks' timestamps, so it never shows a time other than the measured one.
  const paidSeconds = transfer.paid?.seconds;
  useEffect(() => {
    const el = run.current;
    if (!el) return;
    el.style.setProperty("--t", "0");
    if (paidSeconds === undefined) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return void el.style.setProperty("--t", String(paidSeconds));
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now;
      const t = Math.min(paidSeconds, (now - start) / 1000);
      el.style.setProperty("--t", String(t));
      if (t < paidSeconds) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paidSeconds, transfer.orderId]);

  useEffect(() => {
    if (transfer.done) return;
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, [transfer.done]);

  const told = describeTransfer(transfer, now);
  const links = transferLinks(transfer);
  const waitUntil = (transfer.announcedAt ?? transfer.openTs) + ANNOUNCE_COOLDOWN;
  const canAnnounce = now >= waitUntil;

  return (
    <div className={styles.mine}>
      <div
        hidden={!bar}
        className={track.run}
        ref={run}
        data-landed={Boolean(transfer.paid)}
        data-over={Boolean(transfer.paid && transfer.paid.seconds > COURSE)}
        style={{ "--until": transfer.paid ? transfer.paid.seconds : 9999 } as React.CSSProperties}
      >
        <span className={track.bar} />
        {transfer.paid ? (
          <>
            <span className={track.finish} />
            <span className={track.mark}>
              <b>{transfer.paid.seconds} s</b>
              <span>paid</span>
            </span>
          </>
        ) : null}
      </div>
      <div className={styles.story}>
        <p role="status">
          <strong>{told.headline}.</strong> {told.sentence}
        </p>
        <ul className={track.links} hidden={!bar}>
          {links.map((link) => (
            <li key={link.label}>
              <a href={link.href} target="_blank" rel="noreferrer">
                {link.label} <External size={14} />
              </a>
            </li>
          ))}
        </ul>
        {transfer.missed ? (
          <>
            {connected ? (
              <button type="button" className={styles.again} data-primary="true" onClick={() => void announce()} disabled={!canAnnounce || session.announcing}>
                {session.announcing ? "Announcing" : canAnnounce ? "Announce again" : `Announce again in ${waitUntil - now} s`}
              </button>
            ) : (
              <ConnectButton className={styles.again} label="Connect wallet to announce" />
            )}

          </>
        ) : null}
        {transfer.paid || transfer.done ? (
          <button type="button" className={styles.again} onClick={clear}>
            Send another
          </button>
        ) : null}
      </div>
      {session.error ? (
        <p className={styles.problem} role="alert">
          <Alert />
          <span>{session.error.message}</span>
          <button type="button" onClick={dismissError}>
            Dismiss
          </button>
        </p>
      ) : null}
    </div>
  );
}
