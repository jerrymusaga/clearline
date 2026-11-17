"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LEGS, originOf, other, REPO, txUrl } from "@/lib/config";
import { shortHash } from "@/lib/format";
import { timed, type TimedTransfer } from "@/lib/recorded";
import { useSession } from "@/lib/session";
import { External } from "./Icons";
import { SendRow } from "./SendRow";
import { Clock, type ClockHandle } from "./track/Clock";
import { Lane } from "./track/Lane";
import { Ruler } from "./track/Ruler";
import styles from "./Hero.module.css";
import track from "./track/track.module.css";

const SPAN = 20; // seconds across the course
const PUBLISHED_FROM = 8; // Circle's published range for CCTP Fast Transfer, in seconds
const PUBLISHED_TO = 20;
const READY = 0.9; // a beat before each replay starts
const RUN = 9.4; // run long enough for the published lane to reach the start of its range
const REST = 2.6; // hold the finished picture before the next one

/** Start on a two-second transfer, then cycle through every recorded one. */
function replayOrder(all: TimedTransfer[]): TimedTransfer[] {
  const first = all.findIndex((t) => t.seconds === 2 && t.direction === "base->uni");
  return first > 0 ? [...all.slice(first), ...all.slice(0, first)] : all;
}

/**
 * The first screen: a recorded transfer replayed at real speed beside Circle's published figure,
 * and a lane for the visitor's own. Time is drawn to scale, one second the same length everywhere.
 */
export function Hero() {
  const session = useSession();
  const mine = session.transfer;
  const order = useMemo(() => replayOrder(timed), []);
  const [index, setIndex] = useState(0);
  const [landed, setLanded] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const clock = useRef<ClockHandle>(null);
  const hairTime = useRef<HTMLOutputElement>(null);
  const shown = order[index % order.length];

  // Replay: the bar grows one second per second and the clock stops on the measured time.
  useEffect(() => {
    const el = field.current;
    if (!el || !shown || mine) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.style.setProperty("--t", String(SPAN));
      clock.current?.show(shown.seconds, true);
      setLanded(true);
      return;
    }
    setLanded(false);
    let frame = 0;
    let start = 0;
    let done = false;
    const tick = (now: number) => {
      if (!start) start = now + READY * 1000;
      const t = Math.max(0, (now - start) / 1000);
      el.style.setProperty("--t", String(Math.min(t, RUN)));
      clock.current?.show(Math.min(t, shown.seconds), t >= shown.seconds);
      if (!done && t >= shown.seconds) {
        done = true;
        setLanded(true);
      }
      if (t < RUN + REST) frame = requestAnimationFrame(tick);
      else setIndex((i) => i + 1);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [shown, mine]);

  // While the visitor's own transfer is on the track, the clock is theirs and the replay rests.
  useEffect(() => {
    const el = field.current;
    if (!el || !mine) return;
    el.style.setProperty("--t", String(SPAN));
    setLanded(true);
    if (mine.paid) {
      clock.current?.show(mine.paid.seconds, true);
      return;
    }
    let frame = 0;
    const tick = () => {
      clock.current?.show((Date.now() - mine.seenAt) / 1000, false);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [mine]);

  // The judge's hairline: a cursor across the lanes that reads the time under the pointer.
  const readHair = (event: React.PointerEvent<HTMLDivElement>) => {
    const course = event.currentTarget.querySelector<HTMLElement>("[data-course]");
    const box = event.currentTarget.getBoundingClientRect();
    if (!course || !field.current) return;
    const rect = course.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX, rect.left), rect.right);
    event.currentTarget.style.setProperty("--hair", `${x - box.left}px`);
    event.currentTarget.dataset.hair = "on";
    if (hairTime.current) hairTime.current.textContent = `${(((x - rect.left) / rect.width) * SPAN).toFixed(1)} s`;
  };

  const from = LEGS[originOf(shown.direction)];
  const to = LEGS[other(from.key)];

  return (
    <section className={styles.hero} aria-labelledby="hero-title">
      <div className={`wrap ${styles.lead}`}>
        <h1 id="hero-title">USDC across chains in two seconds.</h1>
        <div className={styles.reading}>
          <Clock ref={clock} label="Seconds from the origin block to the payout" />
          {mine ? (
            <p className={styles.caption}>Your transfer, live. Counted from the block your transaction landed in.</p>
          ) : (
            <div className={styles.caption}>
              <p>
                A real testnet transfer of {shown.amount.toFixed(2)} USDC, replayed at real speed.
              </p>
              <ul className={track.links}>
                <li>
                  <a href={txUrl(from.key, shown.openTx)} target="_blank" rel="noreferrer">
                    Opened <External size={14} />
                  </a>
                </li>
                {shown.hubTx ? (
                  <li>
                    <a href={txUrl("lasna", shown.hubTx)} target="_blank" rel="noreferrer">
                      Hub reacted <External size={14} />
                    </a>
                  </li>
                ) : null}
                <li>
                  <a href={txUrl(to.key, shown.payTx)} target="_blank" rel="noreferrer">
                    Paid <External size={14} />
                  </a>
                </li>
              </ul>
            </div>
          )}
        </div>
      </div>

      <div className={track.field} ref={field} style={{ "--span": SPAN } as React.CSSProperties}>
        <div
          className={track.timed}
          onPointerMove={readHair}
          onPointerLeave={(event) => {
            delete event.currentTarget.dataset.hair;
          }}
        >
          <Ruler span={SPAN} step={2} />
          <ol className={track.lanes}>
            <Lane number={1} name="Clearline" detail={<span>{from.name} to {to.name}, order <span className="code">{shortHash(shown.orderId)}</span></span>}>
              <div className={track.run} data-landed={landed} style={{ "--until": shown.seconds } as React.CSSProperties}>
                <span className={track.bar} />
                <span className={track.finish} />
                <span className={track.mark}>
                  <b>{shown.seconds} s</b>
                  <span>paid</span>
                </span>
              </div>
            </Lane>
            <Lane
              number={2}
              name="CCTP Fast"
              detail={
                <span>
                  Circle&rsquo;s <a href={`${REPO}/blob/main/docs/LATENCY.md#baselines-for-comparison`}>published figure</a>, not our measurement
                </span>
              }
            >
              <div className={track.run} data-landed={landed} style={{ "--until": PUBLISHED_FROM } as React.CSSProperties}>
                <span className={track.bar} data-kind="published" />
                <span className={track.hollow} style={{ "--from": PUBLISHED_FROM, "--until": PUBLISHED_TO } as React.CSSProperties}>
                  <span>
                    {PUBLISHED_FROM} to {PUBLISHED_TO} s
                  </span>
                </span>
                <span className={track.finish} style={{ "--until": shown.seconds } as React.CSSProperties} />
              </div>
            </Lane>
          </ol>
          <div className={track.hair} aria-hidden="true">
            <output ref={hairTime} />
          </div>
        </div>
        <ol className={track.lanes} data-last="true" start={3}>
          <Lane number={3} name="Your lane" detail={<span>{mine ? "Your transfer" : "Send your own"}</span>}>
            <SendRow id="hero-send" />
          </Lane>
        </ol>
      </div>
    </section>
  );
}
