import { addressUrl, LEGS, REPO } from "@/lib/config";
import { across, flow, step } from "@/lib/recorded";
import { External } from "./Icons";
import { Lane } from "./track/Lane";
import { Ruler } from "./track/Ruler";
import styles from "./SolverRepay.module.css";
import track from "./track/track.module.css";

const DAY = 86_400;
/** Daily fills the capital figure is worked for. */
const DAILY_FILLS = 1_000_000;

const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/**
 * Solvers, drawn to scale: how long a solver waits to be repaid here and on Across, and what that
 * wait costs in capital. Across's figures are read from its HubPool on Ethereum mainnet by
 * harness/src/across.ts; ours are the recorded solver flow.
 */
export function SolverRepay() {
  const solver = flow("solver");
  const filled = step(solver, "Delivered");
  const repaid = step(solver, "Settled");
  if (!filled || !repaid || !across) return null;

  const ours = repaid.t - filled.t; // seconds from the fill to the escrow arriving on the origin
  const { earliest, latest } = across.repaidAfterSeconds;
  const minutes = (s: number) => Math.round(s / 60);
  const span = Math.ceil(latest / 60 / 10) * 10 + 10; // minutes across the course
  // Money waiting to be repaid at any moment = fills per second × seconds until repaid.
  const capital = (seconds: number) => (DAILY_FILLS / DAY) * seconds;

  return (
    <section className={styles.section} aria-labelledby="repay-title">
      <div className={`wrap ${styles.head}`}>
        <h2 id="repay-title">Solvers are repaid in seconds, not half an hour</h2>
        <p>
          A transfer the pool holds back can be paid by any solver with its own USDC. The hub sees the fill and has the origin release the
          escrow to the solver: {ours} s after the fill in the recorded run. On Across, the same money comes back with the next repayment
          bundle, once that bundle has stood unchallenged for {minutes(across.livenessSeconds)} minutes.
        </p>
      </div>

      <div className={track.field} style={{ "--span": span } as React.CSSProperties}>
        <Ruler span={span} step={10} unit="min" />
        <ol className={track.lanes} data-last="true">
          <Lane number={1} name="Clearline" detail={<span>The hub repays when it sees the fill</span>}>
            <div className={track.run} data-landed="true" style={{ "--t": ours / 60, "--until": ours / 60 } as React.CSSProperties}>
              <span className={track.bar} />
              <span className={track.finish} />
              <span className={track.mark}>
                <b>{ours} s</b>
                <span style={{ color: "var(--paint)" }}>too short to draw at this scale</span>
              </span>
            </div>
          </Lane>
          <Lane
            number={2}
            name="Across"
            detail={
              <span>
                Next bundle, then a {minutes(across.livenessSeconds)}-minute challenge window.{" "}
                <a href={`${REPO}/blob/main/harness/src/across.ts`}>Measured on mainnet</a>
              </span>
            }
          >
            <div className={track.run}>
              <span className={track.hollow} style={{ "--from": earliest / 60, "--until": latest / 60 } as React.CSSProperties}>
                <span>
                  {minutes(earliest)} to {minutes(latest)} min
                </span>
              </span>
            </div>
          </Lane>
        </ol>
      </div>

      <div className={`wrap ${styles.grid}`}>
        <div>
          <h3>What the wait costs</h3>
          <p>
            Money a solver has paid out and not yet been repaid is money it cannot use again. For every {dollars(DAILY_FILLS)} of fills a
            day, that is daily fills × wait ÷ one day:
          </p>
          <dl className={styles.costs}>
            <dt>On Across</dt>
            <dd>
              <b>
                {dollars(capital(earliest))} to {dollars(capital(latest))}
              </b>{" "}
              always waiting, repaid {minutes(earliest)} to {minutes(latest)} minutes after each fill
            </dd>
            <dt>On Clearline</dt>
            <dd>
              <b>{dollars(capital(ours))}</b> waiting, repaid {ours} s after each fill
            </dd>
          </dl>
          <p className={styles.small}>
            Across&rsquo;s window, read from its{" "}
            <a href={`https://etherscan.io/address/${across.hubPool}#readContract`}>HubPool on Ethereum</a>: {across.livenessSeconds} s. Bundles
            in the {across.hours} hours measured: {across.proposals}, a median {minutes(across.intervalSeconds)} minutes apart. The time to
            execute a repayment after the window is not counted, so Across&rsquo;s figures are its best case.
          </p>
        </div>
        <div>
          <h3>What that window buys, and what we trust instead</h3>
          <p>
            Across&rsquo;s window lets anyone dispute a wrong repayment before it is paid. Clearline has no window: it trusts Reactive Network
            to report the fill correctly, the same trust every transfer through the hub relies on. A solver checks the order&rsquo;s escrow on
            the origin before filling, as the resolver tells it to.
          </p>
          <p className={styles.small}>
            Orders are described in ERC-7683 terms by a resolver on each chain.{" "}
            <a href={`${REPO}/blob/main/harness/src/solver.ts`}>A solver that knows only the resolver&rsquo;s address</a> is in the repository.
          </p>
          <dl className={styles.addresses}>
            {(["base", "uni"] as const).map((key) =>
              LEGS[key].resolver ? (
                <div key={key} className={styles.row}>
                  <dt>Resolver, {LEGS[key].name}</dt>
                  <dd>
                    <a className="code" href={addressUrl(key, LEGS[key].resolver!)}>
                      {LEGS[key].resolver} <External size={12} />
                    </a>
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
        </div>
      </div>
    </section>
  );
}
