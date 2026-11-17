import Link from "next/link";
import { LEGS, originOf, other, txUrl } from "@/lib/config";
import { shortHash } from "@/lib/format";
import { stats, timed, type TimedTransfer } from "@/lib/recorded";
import styles from "./ResultsSheet.module.css";

function Tx({ chain, hash }: { chain: Parameters<typeof txUrl>[0]; hash?: string }) {
  if (!hash) return <span>not recorded</span>;
  return (
    <a className="code" href={txUrl(chain, hash)} target="_blank" rel="noreferrer">
      {shortHash(hash)}
    </a>
  );
}

export function ResultsRows({ rows }: { rows: TimedTransfer[] }) {
  return (
    <div className={styles.scroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col" className={styles.route}>
              Route
            </th>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">USDC</th>
            <th scope="col">Opened</th>
            <th scope="col">Hub reacted</th>
            <th scope="col">Paid</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const from = LEGS[originOf(row.direction)];
            const to = LEGS[other(from.key)];
            return (
              <tr key={row.orderId} id={row.orderId}>
                <td className={styles.time}>{row.seconds} s</td>
                <td className={styles.route}>
                  {from.name} to {to.name}, {row.amount.toFixed(2)} USDC
                </td>
                <td className={styles.wide}>{from.name}</td>
                <td className={styles.wide}>{to.name}</td>
                <td className={styles.wide}>{row.amount.toFixed(2)}</td>
                <td className={styles.tx} data-label="Opened">
                  <Tx chain={from.key} hash={row.openTx} />
                </td>
                <td className={styles.tx} data-label="Hub reacted">
                  <Tx chain="lasna" hash={row.hubTx} />
                </td>
                <td className={styles.tx} data-label="Paid">
                  <Tx chain={to.key} hash={row.payTx} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The results sheet on the landing page: the summary in a sentence, then the latest timed transfers. */
export function ResultsSheet({ limit = 6 }: { limit?: number }) {
  const rows = [...timed].reverse().slice(0, limit);
  return (
    <section className={`sheet ${styles.sheet}`} aria-labelledby="results-title">
      <div className="wrap">
        <div className={styles.head}>
          <h2 id="results-title" className="track-voice">
            Results
          </h2>
          <p>
            <b>{stats.count} of {stats.count}</b> timed transfers were delivered: fastest <b>{stats.fastest} s</b>, median <b>{stats.median} s</b>,
            slowest <b>{stats.slowest} s</b>, from the origin block to the payout by block timestamps. Every row opens its three transactions.
          </p>
        </div>
        <ResultsRows rows={rows} />
        <p className={styles.more}>
          <Link href="/results">All {stats.count} results</Link> &middot; <Link href="/results#verify">Check them against the chains</Link>
        </p>
      </div>
    </section>
  );
}
