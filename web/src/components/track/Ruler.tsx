import styles from "./track.module.css";

/** The shared time scale. `step` is the distance between labelled ticks, in seconds. */
export function Ruler({ span = 20, step = 2, unit = "s" }: { span?: number; step?: number; unit?: string }) {
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step);
  return (
    <div className={`${styles.row} ${styles.ruler}`} aria-hidden="true">
      <span className={styles.plateSpace} />
      <span className={styles.plateSpace} />
      <div className={styles.course} data-course>
        {ticks.map((s) => (
          <span key={s} className={styles.tick} style={{ "--at": s } as React.CSSProperties} data-minor={s % (step * 2) !== 0}>
            <span>{s === span ? `${s} ${unit}` : s}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
