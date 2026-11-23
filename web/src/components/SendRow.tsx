"use client";

import { useEffect, useRef, useState } from "react";
import { describeTransfer, transferLinks } from "@/lib/describe";
import { announce, clear, dismissError, type Session } from "@/lib/session";
import { useWallet } from "@/lib/wallet";
import { ConnectButton } from "./ConnectButton";
import type { Transfer } from "@/lib/transfer";
import { Alert, External } from "./Icons";
import styles from "./SendRow.module.css";
import track from "./track/track.module.css";

/** Seconds across the course the lanes share (the hero's time ruler). */
const COURSE = 20;

/** How long before a missed transfer can be announced again (the vault enforces this). */
const ANNOUNCE_COOLDOWN = 60;

/** The visitor's own transfer, drawn on the same time scale as every other lane. */
export function MyRun({ session }: { session: Session }) {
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
        <ul className={track.links}>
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
