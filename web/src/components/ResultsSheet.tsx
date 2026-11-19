import Link from "next/link";
import { stats } from "@/lib/recorded";
import { LatestResults } from "./LatestResults";
import styles from "./ResultsSheet.module.css";

/** The results sheet on the landing page: the measured run in a sentence, then the latest
 *  transfers, read live from the chains. */
export function ResultsSheet({ limit = 6 }: { limit?: number }) {
  return (
    <section className={`sheet ${styles.sheet}`} aria-labelledby="results-title">
      <div className="wrap">
        <div className={styles.head}>
          <h2 id="results-title" className="track-voice">
            Results
          </h2>
          <p>
            In our timed run, <b>{stats.count} of {stats.count}</b> transfers were paid{" "}
            <b>
              {stats.fastest} to {stats.slowest} s
            </b>{" "}
            after their origin block, median <b>{stats.median} s</b>, by block timestamps.
          </p>
        </div>
        <LatestResults limit={limit} />
        <p className={styles.more}>
          <Link href="/results">All {stats.count} results</Link> &middot; <Link href="/results#verify">Check them against the chains</Link>
        </p>
      </div>
    </section>
  );
}
