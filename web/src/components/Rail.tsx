"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { txUrl, type LegKey } from "@/lib/config";
import { conditions, flow, rescue, timed } from "@/lib/recorded";
import { External } from "./Icons";
import { Clock, type ClockHandle } from "./track/Clock";
import { Ruler } from "./track/Ruler";
import styles from "./TwoChains.module.css";
import r from "./Rail.module.css";
import track from "./track/track.module.css";

type Lane = "base" | "rn" | "uni";

/** One recorded run: an event on one chain, Reactive's decision, the payment on the other. */
type Run = {
  key: string;
  label: string; // the tab
  when: string; // the sentence: what happened
  decided: string; // what Reactive tested, on its plate
  paid: string; // beside the time
  seconds: number;
  event: LegKey;
  pay: LegKey;
  /** Where the USDC came from when the event and the payment are on the same chain. */
  from?: LegKey;
  tx: { event: string; reactive?: string; paid: string };
  notes: Record<LegKey, string>;
  /** The same three steps in plain words, for someone who has never used DeFi. */
  plain: { waits: string; happens: string; arrives: string };
};

const SPAN = 4; // seconds across the course
const READY = 0.9; // a beat before each run starts
const REST = 3.6; // hold the finished picture before the next run
const NAME: Record<LegKey, string> = { base: "Base", uni: "Unichain" };
const money = (v: string) => `$${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One run of each kind, from the recorded evidence: a transfer, a rescue, a price, and liquidity returning to a waiting LP. */
function buildRuns(): Run[] {
  const runs: Run[] = [];
  // The most common outcome of the recorded transfers: one paid in 1 s, sent from Unichain.
  const ones = timed.filter((t) => t.seconds === 1 && t.direction === "uni->base");
  const send = ones.sort((a, b) => b.amount - a.amount)[0] ?? timed[0];
  if (send) {
    const from: LegKey = send.direction === "uni->base" ? "uni" : "base";
    const to: LegKey = from === "uni" ? "base" : "uni";
    runs.push({
      key: "send",
      label: "You send",
      when: `When you send ${send.amount.toFixed(2)} USDC on ${NAME[from]}`,
      decided: "deposit seen",
      paid: "paid",
      seconds: send.seconds,
      event: from,
      pay: to,
      tx: { event: send.openTx, reactive: send.hubTx ?? undefined, paid: send.payTx },
      notes: { [from]: "Sent here.", [to]: "Paid here, from the pool." } as Record<LegKey, string>,
      plain: {
        waits: `You send ${send.amount.toFixed(2)} USDC from ${NAME[from]}.`,
        happens: "Reactive Network sees it arrive.",
        arrives: `On ${NAME[to]}, ${send.seconds.toFixed(1)}\u00a0s later.`,
      },
    });
  }
  const rescued = rescue?.rescues.find((x) => x.blockSeconds === 1) ?? rescue?.rescues[0];
  if (rescued) {
    runs.push({
      key: "rescue",
      label: "A loan falls",
      when: "When a borrow puts a loan on Base under its 1.30 line",
      decided: "health under 1.30",
      paid: `repaid ${rescued.repaid.toFixed(2)} USDC`,
      seconds: rescued.blockSeconds ?? rescued.seconds,
      event: "base",
      pay: "base",
      from: "uni",
      tx: { event: rescued.trigger.tx, reactive: rescued.release, paid: rescued.payout },
      notes: { base: "The loan, on Morpho.", uni: "The reserve it is repaid from." },
      plain: {
        waits: "USDC set aside on Unichain to protect a loan.",
        happens: "The loan on Base gets risky.",
        arrives: `It pays the loan down on Base, ${(rescued.blockSeconds ?? rescued.seconds).toFixed(1)}\u00a0s later.`,
      },
    });
  }
  const price = conditions?.triggerRuns.find((x) => x.mode === "price" && x.baseBlocks !== null);
  if (price?.line && price.observed) {
    const below = price.direction === "below";
    runs.push({
      key: "price",
      label: "A price moves",
      when: `When Chainlink's ETH/USD on Base goes ${below ? "below" : "above"} ${money(price.line)}`,
      decided: `${money(price.observed)} ${below ? "<" : ">"} ${money(price.line)}`,
      paid: "paid",
      seconds: (price.baseBlocks ?? 0) * 0.2,
      event: "base",
      pay: "base",
      from: "uni",
      tx: { event: price.event, reactive: price.decided, paid: price.outcomeTx },
      notes: { base: "Chainlink, and the recipient.", uni: "The escrow it is paid from." },
      plain: {
        waits: "USDC set aside on Unichain.",
        happens: `ETH's price goes ${below ? "below" : "above"} ${money(price.line)}.`,
        arrives: `Paid out on Base, ${((price.baseBlocks ?? 0) * 0.2).toFixed(1)}\u00a0s later.`,
      },
    });
  }
  // An LP withdrawal waiting on a short Unichain, paid when a transfer's escrow settles into the pool.
  const lp = flow("lpwait");
  const settled = lp?.steps.find((x) => x.label.startsWith("Settled"));
  const approved = lp?.steps.find((x) => x.label.startsWith("hub reacts"));
  const lpPaid = lp?.steps.find((x) => x.label.startsWith("LpPaid"));
  if (lp?.measured && settled && lpPaid) {
    runs.push({
      key: "liquidity",
      label: "Liquidity returns",
      when: "When USDC lands in Unichain's pool while an LP waits to withdraw",
      decided: "pool can pay",
      paid: "paid",
      seconds: lp.measured.seconds,
      event: "uni",
      pay: "uni",
      tx: { event: settled.tx, reactive: approved?.tx, paid: lpPaid.tx },
      notes: { base: "Where the transfer that brought it was paid.", uni: "The pool, and the LP in line." },
      plain: {
        waits: "An LP asks to withdraw, but Unichain's pool is short, so it waits.",
        happens: "A transfer's USDC lands in the pool.",
        arrives: `The LP is paid on Unichain, ${lp.measured.seconds.toFixed(1)}\u00a0s later.`,
      },
    });
  }
  return runs;
}

const RUNS = buildRuns();

/**
 * The first screen: one track, different events, the same finish. The chains are the outside lanes
 * and Reactive Network is the infield where every run is decided. Each run is a real testnet run,
 * replayed at real speed from its blocks; every mark opens its transaction.
 */
export function Rail() {
  const [index, setIndex] = useState(0);
  const [landed, setLanded] = useState(false);
  const [decided, setDecided] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const lanes = { base: useRef<HTMLDivElement>(null), rn: useRef<HTMLDivElement>(null), uni: useRef<HTMLDivElement>(null) };
  const line = useRef<SVGPolylineElement>(null);
  const source = useRef<SVGPolylineElement>(null);
  const clock = useRef<ClockHandle>(null);
  const legs = useRef({ first: 0, second: 0 });
  const now = useRef(0); // seconds into the current run, for redrawing after a re-layout

  const run = RUNS.length ? RUNS[index % RUNS.length] : undefined;
  const seconds = run?.seconds ?? 0;
  const event: LegKey = run?.event ?? "base";
  const pay: LegKey = run?.pay ?? "uni";

  const drawTo = useCallback(
    (t: number) => {
      now.current = t;
      const { first, second } = legs.current;
      const half = seconds / 2 || 1;
      const drawn = t <= half ? first * (t / half) : first + second * Math.min(1, (t - half) / half);
      line.current?.style.setProperty("stroke-dashoffset", String(first + second - drawn));
    },
    [seconds],
  );

  // The path, measured from the lanes so it holds at every width: from the event at 0 s, through the
  // infield halfway (Reactive's clock is not synchronized with the L2s, so its step is drawn, not
  // timed), to the payment at the measured second.
  const layout = useCallback(() => {
    const box = area.current?.getBoundingClientRect();
    const course = (key: Lane) => lanes[key].current?.getBoundingClientRect();
    const a = course(event), b = course("rn"), c = course(pay);
    if (!box || !a || !b || !c || !line.current) return;
    const x = (s: number) => a.left - box.left + (a.width * s) / SPAN;
    const y = (rect: DOMRect) => rect.top - box.top + rect.height / 2;
    const p = [
      [x(0), y(a)],
      [x(seconds / 2), y(b)],
      [x(seconds), y(c)],
    ];
    line.current.setAttribute("points", p.map((q) => q.join(",")).join(" "));
    legs.current = { first: Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), second: Math.hypot(p[2][0] - p[1][0], p[2][1] - p[1][1]) };
    line.current.style.strokeDasharray = `${legs.current.first + legs.current.second}`;
    // Where the money came from, when it is not the event's chain: from the held USDC to the decision.
    const held = run?.from ? course(run.from) : undefined;
    if (source.current) source.current.setAttribute("points", held ? `${x(0) + 6},${y(held)} ${p[1][0]},${p[1][1]}` : "");
    drawTo(now.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event, pay, seconds, run?.from, drawTo]);

  useEffect(() => {
    layout();
    const observer = new ResizeObserver(layout);
    if (area.current) observer.observe(area.current);
    return () => observer.disconnect();
  }, [layout]);

  // The run: the path is drawn at one second per second, Reactive's plate appears when it reaches
  // the infield, the clock stops on the measured time, then the next kind of run follows.
  useEffect(() => {
    const el = field.current;
    if (!el || !seconds) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.style.setProperty("--t", String(seconds));
      clock.current?.show(seconds, true);
      drawTo(seconds);
      setDecided(true);
      setLanded(true);
      return;
    }
    setLanded(false);
    setDecided(false);
    drawTo(0);
    let frame = 0;
    let start = 0;
    let half = false;
    let done = false;
    const tick = (now: number) => {
      if (!start) start = now + READY * 1000;
      const t = Math.max(0, (now - start) / 1000);
      const shown = Math.min(t, seconds);
      el.style.setProperty("--t", String(shown));
      clock.current?.show(shown, t >= seconds);
      drawTo(shown);
      if (!half && t >= seconds / 2) {
        half = true;
        setDecided(true);
      }
      if (!done && t >= seconds) {
        done = true;
        setLanded(true);
      }
      if (t < seconds + REST) frame = requestAnimationFrame(tick);
      else setIndex((i) => i + 1);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [index, seconds, drawTo]);

  const bar = run ? (
    <div className={track.run} data-landed={landed} style={{ "--until": seconds } as React.CSSProperties}>
      <span className={track.bar} />
      <span className={track.finish} />
      <span className={track.mark}>
        <b>{seconds.toFixed(1)}&nbsp;s</b>
        <span>{run.paid}</span>
      </span>
    </div>
  ) : null;
  const lane = (key: LegKey) => {
    if (!run) return null;
    const isEvent = key === event;
    const isPay = key === pay;
    return (
      <>
        {isEvent && !isPay ? <span className={styles.tick} data-label="Event" data-place={key === "uni" ? "below" : undefined} /> : null}
        {isEvent && isPay ? <span className={styles.tick} /> : null}
        {isPay ? bar : null}
        {!isEvent && !isPay && run.from === key ? <span className={r.held} data-label="USDC held here" /> : null}
      </>
    );
  };

  return (
    <section className={`${styles.hero} ${r.hero}`} aria-labelledby="hero-title">
      <div className={`wrap ${styles.lead}`}>
        <div>
          <h1 id="hero-title">If it happens there, it&rsquo;s paid here.</h1>
          <p className={styles.lede}>
            Reactive Network sees the event and decides. Clearline pays on the other chain about a second later, and nobody has to act there.
          </p>
          <div className={styles.actions}>
            <Link className={styles.go} href="/send">
              Send USDC
            </Link>
            <Link className={styles.also} href="/when">
              Pay when
            </Link>
          </div>
        </div>
        <div className={styles.reading}>
          <Clock ref={clock} label="Seconds from the event's block to the payment" tenths />
          <div className={styles.caption}>
            {run ? (
              <>
                <p className={r.when}>
                  {run.when}: {run.paid} on {NAME[pay]} {seconds.toFixed(1)}&nbsp;s later.
                </p>
                <ul className={track.links}>
                  <li>Real testnet run:</li>
                  <li>
                    <a href={txUrl(event, run.tx.event)} target="_blank" rel="noreferrer">
                      Event <External size={14} />
                    </a>
                  </li>
                  {run.tx.reactive ? (
                    <li>
                      <a href={txUrl("lasna", run.tx.reactive)} target="_blank" rel="noreferrer">
                        Reactive <External size={14} />
                      </a>
                    </li>
                  ) : null}
                  <li>
                    <a href={txUrl(pay, run.tx.paid)} target="_blank" rel="noreferrer">
                      Paid <External size={14} />
                    </a>
                  </li>
                </ul>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="wrap">
        <ol className={r.whens} aria-label="Events, each a real run">
          {RUNS.map((x, i) => (
            <li key={x.key}>
              <button type="button" aria-pressed={i === index % RUNS.length} onClick={() => setIndex(i + Math.floor(index / RUNS.length) * RUNS.length)}>
                <span>{x.label}</span>
                <b>{x.seconds.toFixed(1)}&nbsp;s</b>
              </button>
            </li>
          ))}
        </ol>
      </div>

      <div className={track.field} ref={field} style={{ "--span": SPAN, "--lane": "clamp(4.25rem, 7.4vh, 7rem)" } as React.CSSProperties}>
        <div className={`${track.timed} ${styles.area}`} ref={area}>
          <Ruler span={SPAN} step={1} />
          <ol className={track.lanes} data-last="true">
            <li className={`${track.row} ${track.lane}`}>
              <span className={track.plate} aria-hidden="true">1</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Base Sepolia</span>
                <span>{run?.notes.base}</span>
              </div>
              <div className={track.course} ref={lanes.base}>
                {lane("base")}
              </div>
            </li>
            <li className={`${track.row} ${track.lane} ${styles.infield} ${r.infield}`}>
              <span className={`${track.plate} ${styles.ghost}`} aria-hidden="true">RN</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name} ${r.rnName}`}>Reactive Network</span>
                <span>Decides. Clearline pays.</span>
              </div>
              <div className={track.course} ref={lanes.rn}>
                {run ? (
                  <span
                    className={r.decision}
                    data-shown={decided}
                    data-place={pay === "base" ? "below" : undefined}
                    style={{ "--at": seconds / 2 } as React.CSSProperties}
                  >
                    {run.decided}
                  </span>
                ) : null}
              </div>
            </li>
            <li className={`${track.row} ${track.lane}`}>
              <span className={track.plate} aria-hidden="true">2</span>
              <div className={track.who}>
                <span className={`track-voice ${track.name}`}>Unichain Sepolia</span>
                <span>{run?.notes.uni}</span>
              </div>
              <div className={track.course} ref={lanes.uni}>
                {lane("uni")}
              </div>
            </li>
          </ol>
          <svg className={styles.path} aria-hidden="true">
            <polyline ref={source} className={r.source} data-shown={decided} />
            <polyline ref={line} />
          </svg>
        </div>
      </div>

      {run ? (
        <div className="wrap">
          <ol className={r.steps} aria-label="What happened, in three steps">
            <li data-lit="true">
              <span className={r.stepPlate} aria-hidden="true">1</span>
              <div>
                <b className="track-voice">Money waits</b>
                <p>{run.plain.waits}</p>
              </div>
            </li>
            <li data-lit={decided} className={r.decides}>
              <span className={r.stepPlate} aria-hidden="true">2</span>
              <div>
                <b className="track-voice">Something happens</b>
                <p>{run.plain.happens}</p>
                <p className={r.says}>Reactive Network sees it and says pay.</p>
              </div>
            </li>
            <li data-lit={landed}>
              <span className={r.stepPlate} aria-hidden="true">3</span>
              <div>
                <b className="track-voice">Money arrives</b>
                <p>{run.plain.arrives}</p>
              </div>
            </li>
          </ol>
        </div>
      ) : null}
    </section>
  );
}
