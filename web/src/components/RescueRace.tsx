"use client";

import { useEffect, useRef, useState } from "react";
import { txUrl } from "@/lib/config";
import { formatUsdc } from "@/lib/format";
import type { LiveRescue } from "@/lib/rescue";
import { External } from "./Icons";
import { Ruler } from "./track/Ruler";
import styles from "./TwoChains.module.css";
import track from "./track/track.module.css";

const SPAN = 5; // seconds across the course

/**
 * The latest rescue, replayed at real speed from its blocks: the event that put the loan under its
 * line at 0, the repayment on Base at the measured time, counted in Base's 200 ms blocks. A rescue
 * that lands while the page is open replays as soon as it is read.
 */
export function RescueRace({ live }: { live?: LiveRescue[] }) {
  const last = live?.find((r) => r.payout && r.blocks !== undefined);
  const seconds = last ? Math.round(last.blocks! * 2) / 10 : 0;
  const field = useRef<HTMLDivElement>(null);
  const [landed, setLanded] = useState(false);

  useEffect(() => {
    const el = field.current;
    if (!el || !last) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.style.setProperty("--t", String(seconds));
      setLanded(true);
      return;
    }
    setLanded(false);
    el.style.setProperty("--t", "0");
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now + 600;
      const t = Math.max(0, Math.min(seconds, (now - start) / 1000));
      el.style.setProperty("--t", String(t));
      if (t < seconds) frame = requestAnimationFrame(tick);
      else setLanded(true);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [last?.release, seconds, last]);

  if (!last) return null;
  return (
    <section aria-labelledby="race-title">
      <div className={`wrap ${styles.lead}`} style={{ paddingTop: "1.5rem" }}>
        <div>
          <h2 id="race-title" style={{ fontSize: "var(--step-3)" }}>
            The last rescue, at real speed
          </h2>
          <p className={styles.lede}>
            Replayed from its blocks: the event that put the loan under its line, then the repayment on Base with USDC from Unichain.
          </p>
        </div>
        <div className={styles.reading}>
          <div className={styles.caption}>
            <ul className={track.links}>
              {last.trigger ? (
                <li>
                  <a href={txUrl("base", last.trigger)} target="_blank" rel="noreferrer">Line broken <External size={14} /></a>
                </li>
              ) : null}
              <li>
                <a href={txUrl("lasna", last.release)} target="_blank" rel="noreferrer">Guard and release <External size={14} /></a>
              </li>
              <li>
                <a href={txUrl("base", last.payout!)} target="_blank" rel="noreferrer">Repaid <External size={14} /></a>
              </li>
            </ul>
          </div>
        </div>
      </div>
      <div className={track.field} ref={field} style={{ "--span": SPAN } as React.CSSProperties}>
        <Ruler span={SPAN} step={1} />
        <ol className={track.lanes} data-last="true">
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">1</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Base Sepolia</span>
              <span>The loan, on Morpho Blue.</span>
            </div>
            <div className={track.course}>
              <div className={track.run} data-landed={landed} style={{ "--until": seconds } as React.CSSProperties}>
                <span className={styles.tick} data-label="Under its line" data-place="below" />
                <span className={track.bar} />
                <span className={track.finish} />
                <span className={track.mark}>
                  <b>{seconds.toFixed(1)}&nbsp;s</b>
                  <span>repaid{last.repaid !== undefined ? ` ${formatUsdc(last.repaid)} USDC` : ""}</span>
                </span>
              </div>
            </div>
          </li>
          <li className={`${track.row} ${track.lane} ${styles.infield}`}>
            <span className={`${track.plate} ${styles.ghost}`} aria-hidden="true">RN</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Reactive</span>
              <span>The guard reacts and releases, in one transaction.</span>
            </div>
            <div className={track.course}>
              <span className={styles.tick} style={{ "--at": seconds / 2 } as React.CSSProperties} data-label="releases" />
            </div>
          </li>
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">2</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Unichain Sepolia</span>
              <span>The reserve the USDC comes from.</span>
            </div>
            <div className={track.course} />
          </li>
        </ol>
      </div>
    </section>
  );
}
