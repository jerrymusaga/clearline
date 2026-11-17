import { txUrl, type LegKey } from "@/lib/config";
import { flow, step } from "@/lib/recorded";
import { External } from "./Icons";
import { Lane } from "./track/Lane";
import styles from "./HowItWorks.module.css";
import track from "./track/track.module.css";

type Chain = LegKey | "lasna";
const LANES: { chain: Chain; name: string; role: string }[] = [
  { chain: "base", name: "Base Sepolia", role: "You send here" },
  { chain: "lasna", name: "Reactive", role: "The hub, the only thing in between" },
  { chain: "uni", name: "Unichain Sepolia", role: "You are paid here" },
];

/**
 * The mechanism, as one recorded transfer's five transactions in the order each caused the next.
 * Stations are placed by cause, not by clock: Reactive's clock runs up to a second apart from the
 * other two, so a to-scale drawing would show the hub reacting before what it reacted to.
 */
export function HowItWorks() {
  const f = flow("instant");
  const steps = [
    { chain: "base" as Chain, s: step(f, "OrderOpened"), title: "You escrow USDC", link: "Opened" },
    { chain: "lasna" as Chain, s: step(f, "hub reacts: requests"), title: "The hub asks Unichain to pay", link: "Hub reacted" },
    { chain: "uni" as Chain, s: step(f, "Delivered"), title: "You are paid from the pool", link: "Paid", paid: true },
    { chain: "lasna" as Chain, s: step(f, "hub reacts: releases"), title: "The hub sees the payout", link: "Hub reacted" },
    { chain: "base" as Chain, s: step(f, "Settled"), title: "Your escrow joins the pool", link: "Settled" },
  ].filter((x) => x.s);
  if (steps.length < 5) return null;

  const row = (chain: Chain) => LANES.findIndex((l) => l.chain === chain);
  // Each step to the next: along its own lane to the column boundary, down or up, then along to the station.
  const segments = steps.slice(1).flatMap((x, k) => {
    const a = row(steps[k].chain);
    const b = row(x.chain);
    const mid = k + 1; // boundary between column k and column k + 1
    return [
      { kind: "run", x1: k + 0.5, x2: mid, r: a },
      { kind: "drop", x: mid, r1: Math.min(a, b), r2: Math.max(a, b) },
      { kind: "run", x1: mid, x2: k + 1.5, r: b },
    ];
  });
  // Times only where they mean something: the two L2 events after the first, on clocks that agree.
  const when = (x: (typeof steps)[number]) => (x.chain === "lasna" || x.s!.t === 0 ? null : `+${x.s!.t} s`);

  return (
    <section className={styles.section} aria-labelledby="how-title">
      <div className={`wrap ${styles.head}`}>
        <h2 id="how-title">One contract in between, and nothing off-chain</h2>
        <p>
          The hub is a reactive contract on Reactive Network. It watches both vaults and tells each one what to do. No solver, relayer or
          attester sits between the chains. Below, a recorded transfer&rsquo;s five transactions, in the order each one caused the next.
        </p>
      </div>
      <div className={`${track.field} ${styles.diagram}`} style={{ "--steps": steps.length } as React.CSSProperties}>
        <ol className={track.lanes} data-last="true">
          {LANES.map((lane, r) => (
            <Lane key={lane.chain} number={r + 1} name={lane.name} detail={<span>{lane.role}</span>}>
              <div className={track.run}>
                {steps.map((x, i) =>
                  x.chain === lane.chain ? (
                    <span key={i}>
                      <span className={styles.station} data-paid={x.paid ? "true" : undefined} style={{ "--i": i } as React.CSSProperties} />
                      <span className={styles.label} style={{ "--i": i } as React.CSSProperties}>
                        <b>
                          {i + 1}. {x.title}
                          {when(x) ? `, ${when(x)}` : ""}
                        </b>
                        <a href={txUrl(x.chain, x.s!.tx)} target="_blank" rel="noreferrer">
                          {x.link} <External size={14} />
                        </a>
                      </span>
                    </span>
                  ) : null,
                )}
              </div>
            </Lane>
          ))}
        </ol>
        <div className={styles.line} aria-hidden="true">
          {segments.map((g, k) =>
            g.kind === "run" ? (
              <span key={k} className={styles.run} style={{ "--x1": g.x1, "--x2": g.x2, "--r": g.r } as React.CSSProperties} />
            ) : (
              <span key={k} className={styles.drop} style={{ "--x": g.x, "--r1": g.r1, "--r2": g.r2 } as React.CSSProperties} />
            ),
          )}
        </div>
      </div>
      <ol className={`wrap ${styles.list}`}>
        {steps.map((x, i) => (
          <li key={i}>
            <span className={track.plate} aria-hidden="true">
              {i + 1}
            </span>
            <p>
              <b>{x.title}</b>
              On {LANES[row(x.chain)].name}
              {when(x) ? `, ${when(x)} after you sent` : ""}.{" "}
              <a href={txUrl(x.chain, x.s!.tx)} target="_blank" rel="noreferrer">
                {x.link} <External size={14} />
              </a>
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}
