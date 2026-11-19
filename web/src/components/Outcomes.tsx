import Link from "next/link";
import { FLOW_ORDER, FLOW_TEXT, flowSeconds } from "@/lib/flows";
import { flows } from "@/lib/recorded";
import styles from "./Outcomes.module.css";

/** When a transfer is not paid in two seconds: every other outcome, each recorded on testnet. */
export function Outcomes() {
  const shown = FLOW_ORDER.filter((id) => id !== "instant" && id !== "lp")
    .map((id) => flows.find((f) => f.id === id))
    .filter((f) => f !== undefined);
  // Nothing recorded on this deployment yet: leave the section out rather than show an empty sheet.
  if (shown.length === 0) return null;

  return (
    <>
    <section className={`sheet ${styles.sheet}`} aria-labelledby="outcomes-title">
      <div className={`wrap ${styles.grid}`}>
        <div>
          <h2 id="outcomes-title">When it is not two seconds</h2>
          <p>
            Every transfer ends one of two ways: paid on the other chain, or refunded in full where it started. Never both. These cases were each
            forced on testnet to show what happens.
          </p>
        </div>
        <div>
          <ul className={styles.rows}>
            {shown.map((f) => (
              <li key={f.id}>
                <b>{flowSeconds(f)} s</b>
                <p>
                  <strong>{FLOW_TEXT[f.id].name}</strong>
                  <span>{FLOW_TEXT[f.id].shows}</span>
                </p>
              </li>
            ))}
          </ul>
          <p className={styles.more}>
            <Link href="/results#flows-title">Each one, transaction by transaction</Link>
          </p>
        </div>
      </div>
    </section>
    </>
  );
}
