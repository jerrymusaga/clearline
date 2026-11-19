"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { originOf, other, txUrl, type LegKey } from "@/lib/config";
import { ago, useLatestTransfers, type LiveTransfer } from "@/lib/live";
import { rescue, timed, type TimedTransfer } from "@/lib/recorded";
import { health, oracleAt, priceAtHealth, readLoan, readPlan, releaseFor, type Loan } from "@/lib/rescue";
import { useSession } from "@/lib/session";
import { External } from "./Icons";
import { SendRow } from "./SendRow";
import { Clock, type ClockHandle } from "./track/Clock";
import { Ruler } from "./track/Ruler";
import styles from "./TwoChains.module.css";
import track from "./track/track.module.css";

type Heat = "send" | "rescue";
type Lane = "base" | "rn" | "uni";

const SPAN = 10; // seconds across the course
const READY = 0.9; // a beat before each run starts
const REST = 3.2; // hold the finished picture before the next heat

/** Start on a two-second transfer from Base, then go through every recorded one. */
function replayOrder(all: TimedTransfer[]): TimedTransfer[] {
  const first = all.findIndex((t) => t.seconds === 2 && t.direction === "base->uni");
  return first > 0 ? [...all.slice(first), ...all.slice(0, first)] : all;
}

/**
 * The first screen: the two chains are the outside lanes and Reactive Network is the infield
 * between them. The newest transfers read live from the chains, then the recorded ones, or the
 * recorded rescue, are replayed at real speed, the path drawn crossing from the event to the
 * payout, one second the same length everywhere.
 */
export function TwoChains() {
  const session = useSession();
  const mine = session.transfer;
  // Transfers paid at once, read live; they join the replay at the start of its next cycle, so a
  // run in progress is never swapped out from under the visitor.
  const latest = useLatestTransfers(6);
  const fresh = useRef<LiveTransfer[] | null>(null);
  useEffect(() => {
    const runs = (latest ?? []).filter((t) => t.how === "paid at once" && t.seconds <= SPAN - 2);
    if (runs.length) fresh.current = runs;
  }, [latest]);
  const [order, setOrder] = useState<(TimedTransfer | LiveTransfer)[]>(() => replayOrder(timed));
  const recorded = rescue?.rescues[0];
  const [heat, setHeat] = useState<Heat>("send");
  const [held, setHeld] = useState(false);
  const [index, setIndex] = useState(0);
  const [landed, setLanded] = useState(false);
  // The what-if on our live loan, once the visitor has moved its handle: the lanes answer it.
  const [whatIf, setWhatIf] = useState<WhatIfState | null>(null);
  // What our plan's reserve still holds, read from the guard on Lasna.
  const [reserveLeft, setReserveLeft] = useState<number | null>(null);
  useEffect(() => {
    const borrower = rescue?.demo?.borrower;
    if (!borrower) return;
    let live = true;
    const read = () =>
      readPlan(borrower)
        .then((p) => live && p && setReserveLeft(Number(p.remaining) / 1e6))
        .catch(() => undefined);
    void read();
    const timer = setInterval(read, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  const field = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const lanes = { base: useRef<HTMLDivElement>(null), rn: useRef<HTMLDivElement>(null), uni: useRef<HTMLDivElement>(null) };
  const line = useRef<SVGPolylineElement>(null);
  const clock = useRef<ClockHandle>(null);
  const hairTime = useRef<HTMLOutputElement>(null);
  const legs = useRef({ first: 0, second: 0 });

  const shown = order.length ? order[index % order.length] : undefined;
  const showRescue = heat === "rescue" && !!recorded && !mine;
  // In the what-if, a price above the line starts no rescue: the release waits.
  const quiet = showRescue && !!whatIf && !whatIf.under;
  const seconds = showRescue ? recorded.seconds : (shown?.seconds ?? 0);
  const from: LegKey = showRescue || !shown ? "base" : originOf(shown.direction);
  const to: LegKey = showRescue || !shown ? "base" : other(from);

  // The path, measured from the lanes themselves so it holds at every width: from the event at
  // 0 s, through the infield halfway (Reactive's clock is not synchronized with the L2s, so its
  // step is drawn, not timed), to the payout at the measured second.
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
    const total = legs.current.first + legs.current.second;
    line.current.style.strokeDasharray = `${total}`;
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

  // The run: the bar grows one second per second, the clock stops on the measured time, and
  // unless held, the next heat follows.
  useEffect(() => {
    const el = field.current;
    if (!el || mine || !seconds) return;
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
      if (t < seconds + REST || held) frame = requestAnimationFrame(tick);
      else if (heat === "send" && recorded) setHeat("rescue");
      else {
        setHeat("send");
        if (fresh.current) {
          // Newer transfers were read: replay them first, from the newest.
          setOrder([...fresh.current, ...replayOrder(timed)]);
          fresh.current = null;
          setIndex(0);
        } else setIndex((i) => i + 1);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [heat, index, held, mine, seconds, recorded, drawTo]);

  // While the visitor's own transfer runs, the clock is theirs and the replay rests.
  useEffect(() => {
    const el = field.current;
    if (!el || !mine) return;
    el.style.setProperty("--t", String(SPAN));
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
    const course = lanes.base.current?.getBoundingClientRect();
    const box = event.currentTarget.getBoundingClientRect();
    if (!course) return;
    const x = Math.min(Math.max(event.clientX, course.left), course.right);
    event.currentTarget.style.setProperty("--hair", `${x - box.left}px`);
    event.currentTarget.dataset.hair = "on";
    if (hairTime.current) hairTime.current.textContent = `${(((x - course.left) / course.width) * SPAN).toFixed(1)} s`;
  };

  const choose = (next: Heat) => {
    setHeat(next);
    setHeld(true);
    setWhatIf(null); // a heat chosen again starts from its recorded run
  };

  const run = (lane: LegKey, note: string) => (
    <div className={track.run} data-landed={landed} style={{ "--until": seconds } as React.CSSProperties}>
      <span className={track.bar} />
      <span className={track.finish} />
      <span className={track.mark}>
        <b>{seconds} s</b>
        <span>{note}</span>
      </span>
      <span className={styles.laneKey} data-lane={lane} />
    </div>
  );

  const usdc2 = (n: bigint) => (Number(n) / 1e6).toFixed(2);
  const eventNote = showRescue
    ? whatIf
      ? `health ${whatIf.health.toFixed(2)}`
      : recorded?.health
        ? `Borrow: health ${recorded.health.before.toFixed(2)} to ${recorded.health.after.toFixed(2)}`
        : "Borrow"
    : shown
      ? `${shown.amount.toFixed(2)} USDC sent`
      : "";
  const releaseNote = whatIf ? (whatIf.under ? `would release ${usdc2(whatIf.release)} USDC` : "waits for the line") : "releases";

  return (
    <section className={styles.hero} aria-labelledby="hero-title">
      <div className={`wrap ${styles.lead}`}>
        <div>
          <h1 id="hero-title">USDC between chains in two seconds.</h1>
          <p className={styles.lede}>
            Send it, or set it aside: when your loan on Base falls under its line, your USDC on Unichain repays it two seconds later.
          </p>
        </div>
        <div className={styles.reading}>
          <Clock ref={clock} label={showRescue ? "Seconds from the event to the repayment" : "Seconds from the origin block to the payout"} />
          <div className={styles.caption}>
            {mine ? (
              <p>Your transfer, live. Counted from the block your transaction landed in.</p>
            ) : showRescue ? (
              <>
                <p>
                  {whatIf
                    ? "A what-if on our live loan, drawn at the speed of our recorded rescue:"
                    : `A real testnet rescue, replayed at real speed: ${recorded.repaid} USDC repaid.`}
                </p>
                <ul className={track.links}>
                  <li><a href={txUrl("base", recorded.trigger.tx)} target="_blank" rel="noreferrer">Borrow <External size={14} /></a></li>
                  <li><a href={txUrl("lasna", recorded.release)} target="_blank" rel="noreferrer">Guard and release <External size={14} /></a></li>
                  <li><a href={txUrl("base", recorded.payout)} target="_blank" rel="noreferrer">Repaid <External size={14} /></a></li>
                </ul>
              </>
            ) : shown ? (
              <>
                <p>
                  {"how" in shown
                    ? `A testnet transfer of ${shown.amount.toFixed(2)} USDC, sent ${ago(shown.openTs)}, read from the chains and replayed at real speed.`
                    : `A real testnet transfer of ${shown.amount.toFixed(2)} USDC, replayed at real speed.`}
                </p>
                <ul className={track.links}>
                  <li><a href={txUrl(from, shown.openTx)} target="_blank" rel="noreferrer">Sent <External size={14} /></a></li>
                  {shown.hubTx ? <li><a href={txUrl("lasna", shown.hubTx)} target="_blank" rel="noreferrer">Reactive <External size={14} /></a></li> : null}
                  <li><a href={txUrl(to, shown.payTx)} target="_blank" rel="noreferrer">Paid <External size={14} /></a></li>
                </ul>
              </>
            ) : null}
            {mine || !recorded ? null : (
              <div className={styles.heats} role="group" aria-label="Replay">
                <button type="button" aria-pressed={heat === "send"} onClick={() => choose("send")}>1 Send</button>
                <button type="button" aria-pressed={heat === "rescue"} onClick={() => choose("rescue")}>2 Rescue</button>
                <button type="button" aria-pressed={held} onClick={() => setHeld((h) => !h)}>Hold</button>
              </div>
            )}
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
            {/* While the what-if is drawn, the Base lane is taller: it carries the loan's health. */}
            <li className={`${track.row} ${track.lane}`} style={showRescue && whatIf ? ({ "--lane": "9.5rem" } as React.CSSProperties) : undefined}>
              <span className={track.plate} aria-hidden="true">1</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Base Sepolia</span>
                <span>
                  {showRescue
                    ? whatIf
                      ? `Our live loan at ETH $${whatIf.usd.toLocaleString("en-US")}: ${whatIf.under ? "under" : "above"} its ${whatIf.trigger.toFixed(2)} line.`
                      : "The loan: Morpho Blue, WETH/USDC."
                    : from === "base"
                      ? "You sign once. USDC leaves here."
                      : "The recipient is paid from the pool."}
                </span>
              </div>
              <div className={track.course} ref={lanes.base}>
                {showRescue && whatIf ? (
                  <HealthLane w={whatIf} seconds={seconds} />
                ) : (
                  <>
                    {from === "base" ? <span className={styles.tick} data-label={eventNote} data-place={showRescue ? "above" : undefined} /> : null}
                    {to === "base" ? run("base", showRescue ? "repaid" : "paid") : null}
                  </>
                )}
              </div>
            </li>
            <li className={`${track.row} ${track.lane} ${styles.infield}`}>
              <span className={`${track.plate} ${styles.ghost}`} aria-hidden="true">RN</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Reactive</span>
                <span>{showRescue ? "The guard reacts and Clearline releases the reserve, in one transaction." : "One contract sees it and pays out."}</span>
              </div>
              <div className={track.course} ref={lanes.rn}>
                <span
                  className={styles.tick}
                  style={{ "--at": seconds / 2 } as React.CSSProperties}
                  data-label={showRescue ? releaseNote : "pays out"}
                  data-place={showRescue ? "below" : undefined}
                  data-quiet={quiet || undefined}
                />
              </div>
            </li>
            <li className={`${track.row} ${track.lane}`}>
              <span className={track.plate} aria-hidden="true">2</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Unichain Sepolia</span>
                <span>{showRescue ? "The reserve, held here; it settles into the pool after." : to === "uni" ? "The recipient is paid from the pool." : "You sign once. USDC leaves here."}</span>
              </div>
              <div className={track.course} ref={lanes.uni}>
                {from === "uni" && !showRescue ? <span className={styles.tick} data-label={eventNote} /> : null}
                {to === "uni" && !showRescue ? run("uni", "paid") : null}
                {showRescue && rescue?.demo ? (
                  <span className={styles.held}>
                    {(reserveLeft ?? rescue.demo.reserve).toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC reserve
                  </span>
                ) : null}
              </div>
            </li>
          </ol>
          {/* In the what-if the Base lane draws the loan's health instead, so the path rests. */}
          <svg className={styles.path} aria-hidden="true" data-quiet={(showRescue && !!whatIf) || undefined}>
            <polyline ref={line} />
          </svg>
          <div className={track.hair} aria-hidden="true">
            <output ref={hairTime} />
          </div>
        </div>
        <ol className={track.lanes} data-last="true">
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">3</span>
            {showRescue ? (
              <>
                <div className={track.who}>
                  <span className={`track-voice ${track.name}`}>What if</span>
                  <span>Our live loan, at a price you choose.</span>
                </div>
                <div className={track.course}>
                  <WhatIf
                    onChange={(w) => {
                      setWhatIf(w);
                      setHeld(true);
                    }}
                  />
                </div>
              </>
            ) : (
              <>
                <div className={track.who}>
                  <span className={`track-voice ${track.name}`}>Your lane</span>
                  <span>{mine ? "Your transfer" : "Send your own, or protect a loan with it."}</span>
                </div>
                <div className={track.course}>
                  <SendRow
                    id="hero-send"
                    aside={
                      mine ? null : (
                        <Link className={styles.protect} href="/rescue">
                          Protect a loan
                        </Link>
                      )
                    }
                  />
                </div>
              </>
            )}
          </li>
        </ol>
      </div>
    </section>
  );
}

type WhatIfState = { usd: number; health: number; trigger: number; target: number; under: boolean; release: bigint; repaid: bigint };

/** The what-if on the Base lane: our loan's health against its line, on the lane's own clock.
 *  Above the line it holds; under it, the measured seconds after the event the repayment lifts
 *  it back to the plan's target. Health runs up the lane, scaled to the levels in play. */
function HealthLane({ w, seconds }: { w: WhatIfState; seconds: number }) {
  const lo = Math.min(w.health, w.trigger) - 0.08;
  const hi = Math.max(w.health, w.under ? w.target : w.trigger) + 0.08;
  const y = (h: number) => (100 * (hi - h)) / (hi - lo);
  const at = (s: number) => (100 * s) / SPAN;
  const usdc = (n: bigint) => (Number(n) / 1e6).toFixed(2);
  const said = w.under
    ? `Health ${w.health.toFixed(2)}, under the ${w.trigger.toFixed(2)} line; ${seconds} seconds later repaid ${usdc(w.repaid)} USDC, back to ${w.target.toFixed(2)}.`
    : `Health ${w.health.toFixed(2)}, above the ${w.trigger.toFixed(2)} line: no rescue.`;
  return (
    <div className={styles.health} role="img" aria-label={`What-if: ${said}`}>
      <span className={styles.hline} style={{ top: `${y(w.trigger)}%` }} data-label={`${w.trigger.toFixed(2)} line`} />
      {w.under ? (
        <>
          <span
            className={styles.hseg}
            style={{ left: 0, width: `${at(seconds)}%`, top: `${y(w.health)}%` }}
            data-label={`health ${w.health.toFixed(2)}`}
            data-below="true"
          />
          <span className={styles.hjump} style={{ left: `${at(seconds)}%`, top: `${y(w.target)}%`, height: `${y(w.health) - y(w.target)}%` }} />
          <span className={styles.hseg} style={{ left: `${at(seconds)}%`, right: 0, top: `${y(w.target)}%` }} data-label={`${w.target.toFixed(2)}, restored`} data-right="true" />
          <span className={styles.hmark} style={{ left: `${at(seconds)}%`, top: `${y(w.health)}%` }}>
            <b>{seconds} s</b>
            <span>would repay {usdc(w.repaid)} USDC</span>
          </span>
        </>
      ) : (
        <span className={styles.hseg} style={{ left: 0, right: 0, top: `${y(w.health)}%` }} data-label={`health ${w.health.toFixed(2)}`} />
      )}
    </div>
  );
}

/** A what-if on our demo loan: drag ETH's price and see what Rescue would do, read from the
 *  chains and computed the way Morpho and the guard compute it. Labelled as a what-if. Once the
 *  visitor moves the handle, the lanes above answer it as well. */
function WhatIf({ onChange }: { onChange: (w: WhatIfState) => void }) {
  const [loan, setLoan] = useState<Loan | null>(null);
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof readPlan>>>(null);
  const [usd, setUsd] = useState(0);
  const [touched, setTouched] = useState(false);
  const borrower = rescue?.demo?.borrower;

  useEffect(() => {
    if (!borrower) return;
    let live = true;
    Promise.all([readLoan(borrower), readPlan(borrower)])
      .then(([l, p]) => {
        if (!live || !l) return;
        setLoan(l);
        setPlan(p);
        setUsd(Math.round(l.usd));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [borrower]);

  const price = loan ? oracleAt(loan, usd) : 0n;
  const now = loan ? health(loan, price) : 0;
  const under = !!plan && now < plan.trigger;
  const { release, repaid } = loan && plan ? releaseFor(loan, plan.target, plan.feeBps, price) : { release: 0n, repaid: 0n };

  // Tell the lanes, from the visitor's first move on.
  useEffect(() => {
    if (touched && plan) onChange({ usd, health: now, trigger: plan.trigger, target: plan.target, under, release, repaid });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touched, usd]);

  if (!loan || !plan) return <p className={styles.whatifNote}>Reading our loan from Base Sepolia&hellip;</p>;

  const starts = priceAtHealth(loan, plan.trigger);
  const usdc = (n: bigint) => (Number(n) / 1e6).toFixed(2);
  // The handle reaches a little past the price at which Rescue acts, wherever our loan sits now.
  const low = Math.round(Math.min(loan.usd * 0.75, starts * 0.94));
  const high = Math.round(loan.usd * 1.05);

  return (
    <div className={styles.whatif}>
      <label className={styles.slider}>
        <span>ETH at</span>
        <output>${usd.toLocaleString("en-US")}</output>
        <input
          type="range"
          min={low}
          max={high}
          value={usd}
          onChange={(e) => {
            setUsd(Number(e.target.value));
            setTouched(true);
          }}
          aria-label="ETH price in dollars"
        />
      </label>
      <p className={styles.readout}>
        {under ? (
          <>Health {now.toFixed(2)}, under its {plan.trigger.toFixed(2)} line: Rescue would release {usdc(release)} USDC from Unichain and repay the loan to {plan.target.toFixed(2)}.</>
        ) : (
          <>Health {now.toFixed(2)}. Rescue acts below {plan.trigger.toFixed(2)}, when ETH reaches ${Math.floor(starts).toLocaleString("en-US")}.</>
        )}
        <span className={styles.whatifNote}>
          {touched ? " A what-if on our live loan, drawn on the lanes above." : " A what-if on our live loan; the run above is a recorded rescue."}
        </span>
      </p>
      <Link className={styles.protectMain} href="/rescue">
        Protect a loan
      </Link>
    </div>
  );
}
