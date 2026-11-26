import { txUrl } from "@/lib/config";
import { conditions, type ChainTx } from "@/lib/recorded";
import styles from "./Reach.module.css";

export type Lane = "eth" | "base" | "rn" | "uni";
const LANES: { key: Lane; name: string; short: string }[] = [
  { key: "eth", name: "Ethereum Sepolia", short: "Ethereum" },
  { key: "base", name: "Base Sepolia", short: "Base" },
  { key: "rn", name: "Reactive Network", short: "Reactive" },
  { key: "uni", name: "Unichain Sepolia", short: "Unichain" },
];

/** A numbered stop on a lane, at a point along it (0 to 100), and what it says in the list. */
export type Stop = { lane: Lane; at: number; text: string; time?: string; tx: ChainTx; link: string };

const usdc = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} USDC`;

/**
 * A run drawn on the hero's lanes, plus Ethereum's (or only the lanes it names). From each stop to the
 * next the line is dashed where Reactive Network sees an event, and solid where money is paid.
 */
export function Relay({ title, stops, notes, label, only }: { title?: string; stops: Stop[]; notes: Partial<Record<Lane, string>>; label: string; only?: Lane[] }) {
  const lanes = only ? LANES.filter((l) => only.includes(l.key)) : LANES;
  const y = (lane: Lane) => lanes.findIndex((l) => l.key === lane) * 10 + 5;
  return (
    <article className={styles.relay}>
      {title ? <h3 className={styles.title}>{title}</h3> : null}
      <div className={styles.lanes} role="img" aria-label={label}>
        {lanes.map((l) => (
          <div key={l.key} className={styles.row} data-rn={l.key === "rn" || undefined}>
            <div className={styles.who}>
              <span className="track-voice">
                <span className={styles.long}>{l.name}</span>
                <span className={styles.short}>{l.short}</span>
              </span>
              {notes[l.key] ? <small>{notes[l.key]}</small> : null}
            </div>
            <div />
          </div>
        ))}
        <div className={styles.over}>
          <svg viewBox={`0 0 100 ${lanes.length * 10}`} preserveAspectRatio="none" aria-hidden="true">
            {stops.slice(1).map((s, i) => (
              <line
                key={i}
                x1={stops[i].at}
                y1={y(stops[i].lane)}
                x2={s.at}
                y2={y(s.lane)}
                data-seen={s.lane === "rn" || undefined}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {stops.map((s, i) => (
            <span
              key={i}
              className={styles.plate}
              data-rn={s.lane === "rn" || undefined}
              style={{ left: `${s.at}%`, top: `${(y(s.lane) / (lanes.length * 10)) * 100}%` }}
              aria-hidden="true"
            >
              {i + 1}
            </span>
          ))}
        </div>
      </div>
      <ol className={styles.steps}>
        {stops.map((s, i) => (
          <li key={i}>
            <span className={styles.n} aria-hidden="true">
              {i + 1}
            </span>
            <p>
              {s.text}
              {s.time ? (
                <>
                  {" "}
                  <b className={styles.time}>{s.time}</b>
                </>
              ) : null}{" "}
              <a href={txUrl(s.tx.chain, s.tx.tx)}>{s.link}</a>
            </p>
          </li>
        ))}
      </ol>
    </article>
  );
}

/** Under the hero: two real runs that take the same rail further, with nothing added to it. */
export function Reach() {
  const reach = conditions?.reach;
  if (!reach?.three && !reach?.chain) return null;
  const { three, chain } = reach;
  return (
    <section className={styles.sheet} aria-labelledby="reach-title">
      <div className="wrap">
        <h2 id="reach-title" className={`track-voice ${styles.head}`}>
          How far it goes
        </h2>
        <div className={styles.pair}>
          {three ? (
            <Relay
              title="The event can be on a third chain."
              label={`A market resolves on Ethereum Sepolia, Reactive Network decides, and ${usdc(three.amount)} held on Unichain is paid on Base.`}
              notes={{ uni: `${usdc(three.amount)} held` }}
              stops={[
                { lane: "eth", at: 8, text: "A market on Ethereum resolves YES.", tx: three.event, link: "Result" },
                { lane: "rn", at: 50, text: "Reactive Network sees it and says pay.", tx: three.decided, link: "Decision" },
                {
                  lane: "base",
                  at: 92,
                  text: "It is paid on Base, from the USDC held on Unichain,",
                  time: `${three.seconds} s after the Ethereum block.`,
                  tx: three.paid,
                  link: "Payment",
                },
              ]}
            />
          ) : null}
          {chain ? (
            <Relay
              title="One payment can set off the next."
              label={`A market resolves on Ethereum Sepolia. Bob is paid on Base from Unichain, and that payment arriving pays Carol on Unichain from Base.`}
              notes={{ base: `${usdc(chain.amount / 2)} held`, uni: `${usdc(chain.amount)} held` }}
              stops={[
                { lane: "eth", at: 6, text: "A market on Ethereum resolves YES.", tx: chain.event, link: "Result" },
                { lane: "rn", at: 28, text: "Reactive Network sees it and says pay.", tx: chain.first.release, link: "Decision" },
                {
                  lane: "base",
                  at: 50,
                  text: "Bob is paid on Base, from Unichain,",
                  time: `${chain.first.seconds} s after the Ethereum block.`,
                  tx: chain.first.paid,
                  link: "Payment",
                },
                { lane: "rn", at: 72, text: "Reactive Network sees Bob's payment arrive and says pay.", tx: chain.second.release, link: "Decision" },
                {
                  lane: "uni",
                  at: 94,
                  text: "Carol is paid on Unichain, from Base,",
                  time: `${chain.second.seconds} s after Bob.`,
                  tx: chain.second.paid,
                  link: "Payment",
                },
              ]}
            />
          ) : null}
        </div>
        <p className={styles.foot}>
          Both are ordinary standing orders with an EventTrigger rule. Neither needed a new Clearline contract, and nobody acted after the market
          resolved.
        </p>
      </div>
    </section>
  );
}
