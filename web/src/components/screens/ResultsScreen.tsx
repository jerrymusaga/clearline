import { txUrl } from "@/lib/config";
import { FLOW_ORDER, FLOW_TEXT, flowSeconds, stepLabel } from "@/lib/flows";
import { flows, rescue, stats, timed } from "@/lib/recorded";
import { External } from "../Icons";
import { LatestResults } from "../LatestResults";
import { ResultsRows } from "../ResultsRows";
import { VerifyAll } from "../VerifyAll";
import { Lane } from "../track/Lane";
import { Ruler } from "../track/Ruler";
import track from "../track/track.module.css";
import w from "../work.module.css";

const DIRECTIONS = [
  { key: "base->uni", name: "Base Sepolia", to: "Unichain Sepolia" },
  { key: "uni->base", name: "Unichain Sepolia", to: "Base Sepolia" },
] as const;

export function ResultsScreen() {
  const ordered = FLOW_ORDER.map((id) => flows.find((f) => f.id === id)).filter((f) => f !== undefined);
  // The most transfers paid in any one second, in either direction: the spread's tallest column.
  const tallest = Math.max(1, ...DIRECTIONS.flatMap((d) => [0, 1, 2, 3, 4, 5].map((s) => timed.filter((t) => t.direction === d.key && t.seconds === s).length)));
  // Headroom after the longest run, so every run's time sits beside its bar, never on it.
  const flowSpan = Math.ceil((Math.max(...ordered.map(flowSeconds)) * 1.15) / 10) * 10;

  return (
    <>
      <section className={`wrap ${w.band}`} aria-labelledby="results-title">
        <h1 id="results-title">Proof</h1>
        <p className={w.lead}>
          {stats.count} of {stats.count} timed transfers were paid {stats.fastest} to {stats.slowest} seconds after their origin block, by block
          timestamps. Every figure on this page opens the transactions it comes from.
        </p>
      </section>

      <section
        className={track.field}
        // Lanes tall enough for the tallest column, and each square sized so that column fits.
        style={{ "--span": 5, "--lane": "13rem", "--stack-max": tallest } as React.CSSProperties}
        aria-labelledby="spread-title"
      >
        <h2 id="spread-title" className="visually-hidden">
          Seconds from origin block to payout, by direction
        </h2>
        <Ruler span={5} step={1} />
        <ol className={track.lanes} data-last="true">
          {DIRECTIONS.map((d, i) => {
            const runs = timed.filter((t) => t.direction === d.key);
            const counts = [0, 1, 2, 3, 4, 5].map((s) => runs.filter((t) => t.seconds === s).length);
            return (
              <Lane key={d.key} number={i + 1} name={d.name} detail={<span>To {d.to}, {runs.length} timed transfers</span>}>
                <div className={track.run} role="img" aria-label={counts.map((c, s) => (c ? `${c} paid in ${s} s` : "")).filter(Boolean).join(", ")}>
                  {counts.map((count, s) =>
                    count ? (
                      <span key={s} className={track.stack} style={{ "--at": s } as React.CSSProperties}>
                        {Array.from({ length: count }, (_, k) => (
                          <i key={k} />
                        ))}
                        <b>{count}</b>
                      </span>
                    ) : null,
                  )}
                </div>
              </Lane>
            );
          })}
        </ol>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="latest-title">
        <div className="wrap">
          <h2 id="latest-title">The latest, live</h2>
          <p className={w.note}>A transfer you send appears here seconds after it is paid, timed the same way: origin block to payout block.</p>
          <div style={{ marginTop: "1rem" }}>
            <LatestResults limit={10} />
          </div>
        </div>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="all-title">
        <div className="wrap">
          <h2 id="all-title">Every timed transfer</h2>
          <p className={w.note}>
            Origin block to payout, by block timestamps. Each was sent from one machine through public RPCs, one at a time, in both
            directions.
          </p>
          <VerifyAll />
          <div style={{ marginTop: "1.25rem" }}>
            <ResultsRows rows={[...timed].reverse()} />
          </div>
        </div>
      </section>

      {rescue && rescue.rescues.length ? (
        <section className={`sheet ${w.work}`} aria-labelledby="rescues-proof-title">
          <div className="wrap">
            <h2 id="rescues-proof-title">Every rescue</h2>
            <p className={w.note}>
              A Morpho loan on Base Sepolia repaid with USDC held on Unichain Sepolia. Seconds run from the block of the event that broke the loan&rsquo;s
              line to the block of its repayment, by block timestamps; the guard&rsquo;s reaction and Clearline&rsquo;s release share one Lasna
              transaction.
            </p>
            <div className={w.scroll} style={{ marginTop: "1rem" }}>
              <table className={w.table}>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">What broke the line</th>
                    <th scope="col">Repaid</th>
                    <th scope="col">Transactions</th>
                  </tr>
                </thead>
                <tbody>
                  {rescue.rescues.map((r) => (
                    <tr key={r.release}>
                      <td className="track-voice" style={{ fontSize: "1.75rem" }}>
                        {r.seconds} s
                      </td>
                      <td>{r.trigger.what}</td>
                      <td>{r.repaid} USDC</td>
                      <td>
                        <ul className={track.links}>
                          <li>
                            <a href={txUrl("base", r.trigger.tx)} target="_blank" rel="noreferrer">
                              Line broken <External size={14} />
                            </a>
                          </li>
                          <li>
                            <a href={txUrl("lasna", r.release)} target="_blank" rel="noreferrer">
                              Guard and release <External size={14} />
                            </a>
                          </li>
                          <li>
                            <a href={txUrl("base", r.payout)} target="_blank" rel="noreferrer">
                              Repaid <External size={14} />
                            </a>
                          </li>
                          {r.settled ? (
                            <li>
                              <a href={txUrl("uni", r.settled)} target="_blank" rel="noreferrer">
                                Settled <External size={14} />
                              </a>
                            </li>
                          ) : null}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="flows-title">
        <div className={`wrap ${w.band}`}>
          <h2 id="flows-title" style={{ fontSize: "var(--step-3)" }}>
            Every outcome, recorded
          </h2>
          <p className={w.lead}>
            Not every transfer is paid in two seconds, and each of these was forced on purpose to show what happens. Each bar runs from the first
            transaction to the last, and each cut in it is a transaction on one of the three chains.
          </p>
        </div>
        <div className={track.field} style={{ "--span": flowSpan } as React.CSSProperties}>
          <Ruler span={flowSpan} step={10} />
          <ol className={track.lanes} data-last="true">
            {ordered.map((f, i) => {
              const total = flowSeconds(f);
              const text = FLOW_TEXT[f.id] ?? { name: f.title, shows: "" };
              return (
                <Lane
                  key={f.id}
                  number={i + 1}
                  name={text.name}
                  detail={<span className={track.narrowOnly}>{total} s, first transaction to last</span>}
                >
                  <div style={{ width: "100%", display: "grid", gap: "0.625rem", paddingBlock: "1rem" }}>
                    <p style={{ maxWidth: "70ch", fontWeight: 600 }}>{text.shows}</p>
                    <div className={track.run} data-landed="true" style={{ "--t": total, "--until": total } as React.CSSProperties}>
                      <span className={track.bar} />
                      {f.steps.map((s, k) =>
                        s.chain === "lasna" ? null : (
                          <span key={k} className={track.step} style={{ "--at": s.t } as React.CSSProperties} title={s.label} />
                        ),
                      )}
                      <span className={`${track.mark} ${track.wideOnly}`} style={{ color: "var(--paint)" }}>
                        <b style={{ fontSize: "2.5rem" }}>{total} s</b>
                      </span>
                    </div>
                    <ul className={track.links} aria-label={`${text.name}: transactions`}>
                      {f.steps.map((s, k) => (
                        <li key={k}>
                          <a href={txUrl(s.chain, s.tx)} target="_blank" rel="noreferrer" title={s.label}>
                            {s.chain === "lasna" ? "" : `+${s.t} s `}
                            {stepLabel(s.label)} <External size={14} />
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                </Lane>
              );
            })}
          </ol>
        </div>
      </section>
    </>
  );
}
