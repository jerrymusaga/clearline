"use client";

import { ago, useLatestTransfers } from "@/lib/live";
import { timed } from "@/lib/recorded";
import { ResultsRows } from "./ResultsRows";
import styles from "./ResultsSheet.module.css";

/** The latest transfers, read live from the chains; the timed run's until the first read returns,
 *  or if it cannot. The lead line says which, and that live rows include the outcomes we forced. */
export function LatestResults({ limit = 6 }: { limit?: number }) {
  const latest = useLatestTransfers(limit);
  const live = latest && latest.length > 0;
  const rows = live ? latest : [...timed].reverse().slice(0, limit);
  return (
    <>
      <p className={styles.lead} aria-live="polite">
        {live ? (
          <>
            Below, the latest paid transfers on the route, anyone&rsquo;s, read live from the chains; the newest was sent {ago(latest[0]!.openTs)}.
            Some are ones we forced to be held for finality, queued or filled by a solver, and each says so. Every row opens its three
            transactions.
          </>
        ) : (
          <>Below, the latest transfers of the timed run{latest ? "" : ", while the newest are read from the chains"}. Every row opens its three transactions.</>
        )}
      </p>
      <ResultsRows rows={rows} />
    </>
  );
}
