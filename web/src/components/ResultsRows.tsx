import { LEGS, originOf, other, txUrl } from "@/lib/config";
import { shortHash } from "@/lib/format";
import type { LiveTransfer } from "@/lib/live";
import type { TimedTransfer } from "@/lib/recorded";
import styles from "./ResultsSheet.module.css";

function Tx({ chain, hash }: { chain: Parameters<typeof txUrl>[0]; hash?: string }) {
  if (!hash) return <span>not recorded</span>;
  return (
    <a className="code" href={txUrl(chain, hash)} target="_blank" rel="noreferrer">
      {shortHash(hash)}
    </a>
  );
}

/** Transfers as rows: the seconds, the route, and the three transactions. A transfer read live
 *  that was not paid at once says how it was paid under its time. */
export function ResultsRows({ rows }: { rows: (TimedTransfer | LiveTransfer)[] }) {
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
            const how = "how" in row && row.how !== "paid at once" ? row.how : null;
            return (
              <tr key={row.orderId} id={row.orderId}>
                <td className={styles.time}>
                  {row.seconds} s{how ? <small className={styles.how}>{how}</small> : null}
                </td>
                <td className={styles.route}>
                  {from.name} to {to.name}, {row.amount.toFixed(2)} USDC{how ? `, ${how}` : ""}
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
