"use client";

import { useState } from "react";
import { timed } from "@/lib/recorded";
import { verifyAll, type Verdict } from "@/lib/verify";
import styles from "./VerifyAll.module.css";

/**
 * "Don't trust this page": re-derive every timed transfer from the three chains, in the browser.
 * Each verdict marks its row in the table below (rows carry the order id as their id).
 */
export function VerifyAll() {
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [running, setRunning] = useState(false);
  const done = verdicts.length;
  const good = verdicts.filter((v) => v.ok).length;
  const bad = verdicts.filter((v) => !v.ok);

  async function run() {
    setRunning(true);
    setVerdicts([]);
    document.querySelectorAll("tr[data-verified]").forEach((row) => row.removeAttribute("data-verified"));
    await verifyAll(timed, (v) => {
      setVerdicts((all) => [...all, v]);
      document.getElementById(v.orderId)?.setAttribute("data-verified", v.ok ? "match" : "mismatch");
    });
    setRunning(false);
  }

  return (
    <div className={styles.box} id="verify">
      <div className={styles.row}>
        <p>
          Don&rsquo;t take this table on trust. Your browser can fetch each transfer&rsquo;s three transactions from the chains&rsquo; public
          RPCs, check that each one carries this order, and work out the seconds again from the block timestamps.
        </p>
        <button type="button" className={styles.button} onClick={() => void run()} disabled={running}>
          {running ? `Checking ${done} of ${timed.length}` : done ? "Check again" : `Check all ${timed.length} against the chains`}
        </button>
      </div>
      {done > 0 ? (
        <p className={styles.result} role="status">
          {running ? (
            <>
              {good} of {done} checked so far match the chains.
            </>
          ) : bad.length === 0 ? (
            <>
              <b>
                {good} of {timed.length} match.
              </b>{" "}
              Every transaction exists and succeeded, carries its order, and the payout&rsquo;s block is the recorded number of seconds after
              the order&rsquo;s.
            </>
          ) : (
            <>
              <b>
                {good} of {timed.length} match.
              </b>{" "}
              {bad.length} could not be confirmed: {bad.map((v) => v.problem).filter((p, i, all) => all.indexOf(p) === i).join("; ")}. Their
              rows are marked below.
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}
