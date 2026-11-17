import Link from "next/link";
import { addressUrl, LEGS, REPO } from "@/lib/config";
import { FLOW_ORDER, FLOW_TEXT, flowSeconds } from "@/lib/flows";
import { flow, flows, step } from "@/lib/recorded";
import styles from "./Outcomes.module.css";

/** When a transfer is not paid in two seconds: every other outcome, each recorded on testnet. */
export function Outcomes() {
  const shown = FLOW_ORDER.filter((id) => id !== "instant" && id !== "lp")
    .map((id) => flows.find((f) => f.id === id))
    .filter((f) => f !== undefined);
  const solver = flow("solver");
  const filled = step(solver, "Delivered");
  const repaid = step(solver, "Settled");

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
    <section className={styles.solvers} aria-labelledby="solvers-title">
      <div className={`wrap ${styles.grid}`}>
        <div>
          <h2 id="solvers-title">Open to solvers</h2>
          <p>
            A transfer the pool holds back can be paid by anyone with their own USDC. The hub repays the escrow on the origin
            {filled && repaid ? `, ${repaid.t - filled.t} s after the fill in the recorded run` : ""}. Orders are described in ERC-7683 terms by a
            resolver on each chain.
          </p>
        </div>
        <div>
          <p>
            <a href={`${REPO}/blob/main/harness/src/solver.ts`}>A solver that knows only the resolver&rsquo;s address</a> is in the repository.
          </p>
          <dl>
            {(["base", "uni"] as const).map((key) =>
              LEGS[key].resolver ? (
                <div key={key} style={{ display: "contents" }}>
                  <dt>Resolver, {LEGS[key].name}</dt>
                  <dd>
                    <a className="code" href={addressUrl(key, LEGS[key].resolver!)}>
                      {LEGS[key].resolver}
                    </a>
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
        </div>
      </div>
    </section>
    </>
  );
}
