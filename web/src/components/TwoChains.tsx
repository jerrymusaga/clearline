"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { originOf, other, txUrl, type LegKey } from "@/lib/config";
import { formatUsdc } from "@/lib/format";
import { useLatestTransfers, type LiveTransfer } from "@/lib/live";
import { stats, timed, type TimedTransfer } from "@/lib/recorded";
import { useSession } from "@/lib/session";
import { External } from "./Icons";
import { SendRow } from "./SendRow";
import { Clock, type ClockHandle } from "./track/Clock";
import { Ruler } from "./track/Ruler";
import styles from "./TwoChains.module.css";
import track from "./track/track.module.css";

type Lane = "base" | "rn" | "uni";

const SPAN = 10; // seconds across the course
const READY = 0.9; // a beat before each run starts
const REST = 3.2; // hold the finished picture before the next run

/** Start on a two-second transfer from Base, then go through every recorded one. */
function replayOrder(all: TimedTransfer[]): TimedTransfer[] {
  const first = all.findIndex((t) => t.seconds === 2 && t.direction === "base->uni");
  return first > 0 ? [...all.slice(first), ...all.slice(0, first)] : all;
}

/**
 * The first screen: the two chains are the outside lanes and Reactive Network is the infield
 * between them. Real transfers, the newest read live from the chains, are replayed at real
 * speed, and the visitor's own send runs in the same lanes.
 */
export function TwoChains() {
  const session = useSession();
  const mine = session.transfer;
  // Transfers paid at once, read live; they join the replay at the start of its next cycle.
  const latest = useLatestTransfers(6);
  const fresh = useRef<LiveTransfer[] | null>(null);
  useEffect(() => {
    const runs = (latest ?? []).filter((t) => t.how === "paid at once" && t.seconds <= SPAN - 2);
    if (runs.length) fresh.current = runs;
  }, [latest]);
  const [order, setOrder] = useState<(TimedTransfer | LiveTransfer)[]>(() => replayOrder(timed));
  const [index, setIndex] = useState(0);
  const [landed, setLanded] = useState(false);

  const field = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const lanes = { base: useRef<HTMLDivElement>(null), rn: useRef<HTMLDivElement>(null), uni: useRef<HTMLDivElement>(null) };
  const line = useRef<SVGPolylineElement>(null);
  const clock = useRef<ClockHandle>(null);
  const hairTime = useRef<HTMLOutputElement>(null);
  const legs = useRef({ first: 0, second: 0 });

  const shown = order.length ? order[index % order.length] : undefined;
  // The visitor's own transfer, once sent, takes the lanes; until it is paid its run has no end yet.
  const seconds = mine ? (mine.paid?.seconds ?? 0) : (shown?.seconds ?? 0);
  const from: LegKey = mine ? mine.from : shown ? originOf(shown.direction) : "base";
  const to: LegKey = other(from);
  const running = Boolean(mine && !mine.paid);
  // From Send until the deposit is in a block the replay rests, so no one else's run lands meanwhile.
  const preparing = !mine && !["idle", "running", "done"].includes(session.phase);

  // The path, measured from the lanes so it holds at every width: from the send at 0 s, through
  // the infield halfway (Reactive's clock is not synchronized with the L2s, so its step is drawn,
  // not timed), to the payout at the measured second.
  const layout = useCallback(() => {
    const box = area.current?.getBoundingClientRect();
    const course = (key: Lane) => lanes[key].current?.getBoundingClientRect();
    const a = course(from), b = course("rn"), c = course(to);
    if (!box || !a || !b || !c || !line.current) return;
    const x = (s: number) => a.left - box.left + (a.width * s) / SPAN;
    const y = (r: DOMRect) => r.top - box.top + r.height / 2;
    const p = [
      [x(0), y(a)],
      [x(seconds / 2), y(b)],
      [x(seconds), y(c)],
    ];
    line.current.setAttribute("points", p.map((q) => q.join(",")).join(" "));
    legs.current = { first: Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), second: Math.hypot(p[2][0] - p[1][0], p[2][1] - p[1][1]) };
    line.current.style.strokeDasharray = `${legs.current.first + legs.current.second}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, seconds]);

  /** Draw the path up to `t` seconds: each leg takes half the run, at one second per second. */
  const drawTo = useCallback(
    (t: number) => {
      const { first, second } = legs.current;
      const half = seconds / 2 || 1;
      const drawn = t <= half ? first * (t / half) : first + second * Math.min(1, (t - half) / half);
      line.current?.style.setProperty("stroke-dashoffset", String(first + second - drawn));
    },
    [seconds],
  );

  useEffect(() => {
    layout();
    const observer = new ResizeObserver(layout);
    if (area.current) observer.observe(area.current);
    return () => observer.disconnect();
  }, [layout]);

  // The run: the bar grows one second per second, the clock stops on the measured time, then the
  // next transfer follows.
  useEffect(() => {
    const el = field.current;
    if (!el || mine || !seconds) return;
    if (preparing) {
      el.style.setProperty("--t", "0");
      clock.current?.show(0, false);
      setLanded(false);
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.style.setProperty("--t", String(SPAN));
      clock.current?.show(seconds, true);
      drawTo(seconds);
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
      el.style.setProperty("--t", String(Math.min(t, seconds)));
      clock.current?.show(Math.min(t, seconds), t >= seconds);
      drawTo(Math.min(t, seconds));
      if (!done && t >= seconds) {
        done = true;
        setLanded(true);
      }
      if (t < seconds + REST) frame = requestAnimationFrame(tick);
      else if (fresh.current) {
        // Newer transfers were read: replay them first, from the newest.
        setOrder([...fresh.current, ...replayOrder(timed)]);
        fresh.current = null;
        setIndex(0);
      } else setIndex((i) => i + 1);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [index, mine, seconds, drawTo, preparing]);

  // The visitor's own transfer takes the lanes and the replay rests. Until the payout is found the
  // clock holds at zero; then the run is drawn at real speed from the two blocks' timestamps, the
  // same rule as every replay, so the seconds on screen are always the measured ones.
  const [mineLanded, setMineLanded] = useState(false);
  const paidSeconds = mine?.paid?.seconds;
  useEffect(() => {
    const el = field.current;
    if (!el || !mine) return;
    setMineLanded(false);
    el.style.setProperty("--t", "0");
    clock.current?.show(0, false);
    if (paidSeconds === undefined) return;
    layout();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.style.setProperty("--t", String(paidSeconds));
      clock.current?.show(paidSeconds, true);
      drawTo(paidSeconds);
      setMineLanded(true);
      return;
    }
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now;
      const t = Math.min(paidSeconds, (now - start) / 1000);
      el.style.setProperty("--t", String(t));
      clock.current?.show(t, t >= paidSeconds);
      drawTo(t);
      if (t < paidSeconds) frame = requestAnimationFrame(tick);
      else setMineLanded(true);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine?.orderId, paidSeconds, layout, drawTo]);

  // The judge's hairline: a cursor across the lanes that reads the time under the pointer.
  const readHair = (event: React.PointerEvent<HTMLDivElement>) => {
    const course = lanes.base.current?.getBoundingClientRect();
    const box = event.currentTarget.getBoundingClientRect();
    if (!course) return;
    const x = Math.min(Math.max(event.clientX, course.left), course.right);
    event.currentTarget.style.setProperty("--hair", `${x - box.left}px`);
    event.currentTarget.dataset.hair = "on";
    if (hairTime.current) hairTime.current.textContent = `${(((x - course.left) / course.width) * SPAN).toFixed(1)} s`;
  };

  const run = () => (
    <div className={track.run} data-landed={mine ? mineLanded : landed} style={{ "--until": running ? 9999 : seconds } as React.CSSProperties}>
      <span className={track.bar} />
      <span className={track.finish} />
      <span className={track.mark}>
        <b>{seconds} s</b>
        <span>paid</span>
      </span>
    </div>
  );
  const sent = mine ? `${formatUsdc(mine.order.amount)} USDC sent` : shown ? `${shown.amount.toFixed(2)} USDC sent` : "";
  const links = mine
    ? { sent: mine.openTx, hub: mine.hubTx, paid: mine.paid?.tx }
    : shown
      ? { sent: shown.openTx, hub: shown.hubTx, paid: shown.payTx }
      : null;

  return (
    <section className={styles.hero} aria-labelledby="hero-title">
      <div className={`wrap ${styles.lead}`}>
        <div>
          <h1 id="hero-title">USDC between chains in about two seconds.</h1>
          <p className={styles.lede}>
            Send USDC from Base Sepolia to Unichain Sepolia, or back. The clock starts when your deposit lands in a block and stops when you are paid on the other chain.
          </p>
        </div>
        <div className={styles.reading}>
          <Clock ref={clock} label="Seconds from the origin block to the payout" />
          <div className={styles.caption}>
            {preparing ? (
              <p>Your transfer: the clock starts when your deposit lands in a block.</p>
            ) : links ? (
              <>
                <p>
                  {mine
                    ? mine.paid
                      ? `Your transfer: paid ${mine.paid.seconds} s after your deposit's block, drawn from the block timestamps.`
                      : "Your deposit is in a block. Waiting for the payout."
                    : (
                      <>
                        A real testnet transfer, replayed at real speed.
                        <br />
                        Of {stats.count} timed, the median was {stats.median}&nbsp;s.
                      </>
                    )}
                </p>
                <ul className={track.links}>
                  <li><a href={txUrl(from, links.sent)} target="_blank" rel="noreferrer">Sent <External size={14} /></a></li>
                  {links.hub ? <li><a href={txUrl("lasna", links.hub)} target="_blank" rel="noreferrer">Reactive <External size={14} /></a></li> : null}
                  {links.paid ? <li><a href={txUrl(to, links.paid)} target="_blank" rel="noreferrer">Paid <External size={14} /></a></li> : null}
                </ul>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className={track.field} ref={field} style={{ "--span": SPAN, "--lane": "clamp(5rem, 8.8vh, 8.25rem)" } as React.CSSProperties}>
        <div
          className={`${track.timed} ${styles.area}`}
          ref={area}
          onPointerMove={readHair}
          onPointerLeave={(event) => {
            delete event.currentTarget.dataset.hair;
          }}
        >
          <Ruler span={SPAN} step={1} />
          <ol className={track.lanes}>
            <li className={`${track.row} ${track.lane}`}>
              <span className={track.plate} aria-hidden="true">1</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Base Sepolia</span>
                <span>{from === "base" ? "You send from here." : "Paid here, from the pool."}</span>
              </div>
              <div className={track.course} ref={lanes.base}>
                {preparing ? null : from === "base" ? <span className={styles.tick} data-label={sent} /> : run()}
              </div>
            </li>
            <li className={`${track.row} ${track.lane} ${styles.infield}`}>
              <span className={`${track.plate} ${styles.ghost}`} aria-hidden="true">RN</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Reactive</span>
                <span>One contract sees it and pays out.</span>
              </div>
              <div className={track.course} ref={lanes.rn}>
                {preparing ? null : (
                  <span
                    className={styles.tick}
                    style={{ "--at": seconds / 2 } as React.CSSProperties}
                    data-label="pays out"
                    data-place={from === "uni" ? "below" : undefined}
                  />
                )}
              </div>
            </li>
            <li className={`${track.row} ${track.lane}`}>
              <span className={track.plate} aria-hidden="true">2</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Unichain Sepolia</span>
                <span>{to === "uni" ? "Paid here, from the pool." : "You send from here."}</span>
              </div>
              <div className={track.course} ref={lanes.uni}>
                {preparing ? null : from === "uni" ? <span className={styles.tick} data-label={sent} data-place="below" /> : run()}
              </div>
            </li>
          </ol>
          <svg className={styles.path} aria-hidden="true" data-quiet={running || preparing || undefined}>
            <polyline ref={line} />
          </svg>
          <div className={track.hair} aria-hidden="true">
            <output ref={hairTime} />
          </div>
        </div>
        <ol className={track.lanes} data-last="true">
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">3</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Your lane</span>
              <span>{mine ? "Your transfer" : "Send your own."}</span>
            </div>
            <div className={track.course}>
              <SendRow id="hero-send" bar={false} />
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}
