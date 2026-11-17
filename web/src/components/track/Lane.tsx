import styles from "./track.module.css";

/** One lane: a stencilled number plate, who is in it, and the course where time is drawn. */
export function Lane({ number, name, children, detail }: { number: number; name: string; detail: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className={`${styles.row} ${styles.lane}`}>
      <span className={styles.plate} aria-hidden="true">
        {number}
      </span>
      <div className={styles.who}>
        <span className={`track-voice ${styles.name}`}>{name}</span>
        {detail}
      </div>
      <div className={styles.course}>{children}</div>
    </li>
  );
}
