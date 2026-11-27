import Link from "next/link";
import { conditions, rescue, stats } from "@/lib/recorded";
import styles from "./Uses.module.css";

const USES = [
  { name: "Send", text: "When you send USDC on one chain, it is paid on the other a second or two later.", href: "/send", action: "Send USDC" },
  {
    name: "Pay when",
    text: "When something happens, such as a price crossing your line, anyone on the other chain is paid. You write a rule, not a contract.",
    href: "/when",
    action: "Pay when",
  },
  {
    name: "Rescue",
    text: "When your Morpho loan on Base falls under the line you set, USDC you keep on Unichain repays it.",
    href: "/rescue",
    action: "Protect a loan",
  },
  {
    name: "Earn",
    text: "Every payment comes from one pool on both chains. Add USDC and earn its fee; if the pool is short when you withdraw, you are paid the moment USDC lands.",
    href: "/pool",
    action: "See the pool",
  },
  {
    name: "Build",
    text: "Write your own when: a contract on Reactive Network that decides, and Clearline pays for it.",
    href: "/build",
    action: "Build on it",
  },
];

/** Under the hero: each thing Clearline does, as the event that sets it off, then the measured proof. */
export function Uses() {
  const bench = rescue?.benchmark;
  const price = conditions?.triggerRuns.find((r) => r.mode === "price" && r.baseBlocks !== null);
  return (
    <section className={`sheet ${styles.sheet}`} aria-labelledby="uses-title">
      <div className="wrap">
        <h2 id="uses-title" className="visually-hidden">
          What you can do
        </h2>
        <ul className={styles.list}>
          {USES.map((use) => (
            <li key={use.name}>
              <span className={`track-voice ${styles.name}`}>{use.name}</span>
              <p>{use.text}</p>
              <Link className={styles.action} href={use.href}>
                {use.action}
              </Link>
            </li>
          ))}
        </ul>
        <p className={styles.proof}>
          Measured on testnet: <b>{stats.count} of {stats.count}</b> transfers paid{" "}
          <b>
            {stats.fastest} to {stats.slowest} s
          </b>{" "}
          after their origin block
          {bench ? (
            <>
              ; {bench.count} loans repaid a median <b>{bench.median.toFixed(1)} s</b> after the borrow that put them under their line
            </>
          ) : null}
          {price?.baseBlocks ? (
            <>
              ; a payment made <b>{(price.baseBlocks * 0.2).toFixed(1)} s</b> after a Chainlink update crossed its line
            </>
          ) : null}
          . Contracts on Reactive Network decide every one; nothing off-chain sits between the chains.{" "}
          <Link href="/results">Every transaction</Link> &middot; <Link href="/build">How it works</Link>
        </p>
      </div>
    </section>
  );
}
