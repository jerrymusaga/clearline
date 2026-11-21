import Link from "next/link";
import { rescue, stats } from "@/lib/recorded";
import styles from "./Uses.module.css";

const USES = [
  { name: "Send", text: "USDC to the other chain, paid about two seconds after your deposit lands.", href: "/send", action: "Send USDC" },
  {
    name: "Protect a loan",
    text: "Keep USDC on Unichain. If your Morpho loan on Base falls under the line you set, it is repaid from there in about two seconds.",
    href: "/rescue",
    action: "Protect a loan",
  },
  { name: "Earn", text: "Add USDC to the pool every transfer is paid from, and earn its fee.", href: "/pool", action: "See the pool" },
];

/** Under the hero: what Clearline does, one line each, then the measured proof in one sentence. */
export function Uses() {
  const repaid = rescue?.rescues[0];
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
          after their origin block, median <b>{stats.median} s</b>
          {repaid ? (
            <>
              , and a loan repaid <b>{repaid.seconds} s</b> after the borrow that put it under its line
            </>
          ) : null}
          . Nothing off-chain sits between the chains: one contract on Reactive Network does the work.{" "}
          <Link href="/results">Every transaction</Link> &middot; <Link href="/build">How it works</Link>
        </p>
      </div>
    </section>
  );
}
