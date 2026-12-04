"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatEther, parseUnits, type Address, type Hex } from "viem";
import { LEGS, txUrl, USDC_FAUCET } from "@/lib/config";
import { formatUsdc, formatUsdcCents } from "@/lib/format";
import { rescue as recorded } from "@/lib/recorded";
import {
  cancelPlan,
  finalityDelay,
  health,
  marketAvailable,
  needsApproval,
  openTestLoan,
  oracleAt,
  priceAtHealth,
  protect,
  readGuard,
  readLoan,
  readPlan,
  readRescues,
  releaseFor,
  testBorrow,
  borrowPast,
  borrowPastLine,
  testLoan,
  TEST_COLLATERAL,
  type GuardState,
  type LiveRescue,
  type Loan,
} from "@/lib/rescue";
import { useRoute } from "@/lib/route";
import { useBalances } from "@/lib/useBalances";
import { connect, rejected, useWallet } from "@/lib/wallet";
import { ConnectButton } from "../ConnectButton";
import { RescueRace } from "../RescueRace";
import { Alert, ArrowRight, External, Minus, Plus } from "../Icons";
import track from "../track/track.module.css";
import w from "../work.module.css";
import s from "./RescueScreen.module.css";

type Plan = NonNullable<Awaited<ReturnType<typeof readPlan>>>;

const LIMITS = { reserve: [1, 50], act: [1.05, 2.5], restore: [1.1, 3] } as const;
const STEP = { reserve: 1, act: 0.05, restore: 0.05 } as const;
/** Base Sepolia ETH a test loan needs: the collateral and a margin for four transactions. */
const TEST_GAS = TEST_COLLATERAL + 200_000_000_000_000n;

/** Re-run `read` every `ms` while mounted, and whenever `key` changes. */
function usePoll<T>(read: () => Promise<T>, ms: number, key: unknown): [T | undefined, () => void] {
  const [value, setValue] = useState<T>();
  const [bump, setBump] = useState(0);
  useEffect(() => {
    let live = true;
    const run = () =>
      read()
        .then((v) => live && setValue(v))
        .catch(() => undefined);
    void run();
    const timer = setInterval(run, ms);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, key, bump]);
  return [value, () => setBump((b) => b + 1)];
}

const usd = (n: number) => `$${Math.floor(n).toLocaleString("en-US")}`;
const fixed = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : "–");
const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function message(error: unknown): string {
  if (rejected(error)) return "You closed the wallet request.";
  const e = error as { shortMessage?: string; message?: string };
  return (e?.shortMessage ?? e?.message ?? String(error)).split("\n")[0];
}

export function RescueScreen() {
  const wallet = useWallet();
  const route = useRoute();
  const me = wallet.status === "connected" ? wallet.address : undefined;
  const ours = recorded?.demo?.borrower as Address | undefined;

  const [ourLoan] = usePoll(() => (ours ? readLoan(ours) : Promise.resolve(null)), 12_000, ours);
  const [ourPlan] = usePoll(() => (ours ? readPlan(ours) : Promise.resolve(null)), 12_000, ours);
  const [guard] = usePoll<GuardState | null>(readGuard, 20_000, 0);
  const [delay] = usePoll(finalityDelay, 600_000, 0);
  const [available] = usePoll(marketAvailable, 30_000, 0);
  const [myLoan, rereadLoan] = usePoll(() => (me ? readLoan(me) : Promise.resolve(null)), 12_000, me);
  const [myPlan, rereadPlan] = usePoll(() => (me ? readPlan(me) : Promise.resolve(null)), 8_000, me);
  const borrowers = useMemo(() => [ours, me].filter((a): a is Address => !!a), [ours, me]);
  const loansKey = borrowers.join();
  // Each reading carries the set of loans it was made for, so a reading for a new set (a wallet
  // just connected) is never compared against the old one.
  const [reading] = usePoll(() => readRescues(borrowers).then((list) => ({ key: loansKey, list })), 5_000, loansKey);
  const live = reading?.list;

  const [busy, setBusy] = useState<{ flow: "loan" | "protect" | "cancel" | "test"; step: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ standingId: Hex; tx: Hex } | null>(null);
  const [reserve, setReserve] = useState(5);
  const [act, setAct] = useState(1.3);
  const [restore, setRestore] = useState(1.45);
  const [twoTx, setTwoTx] = useState<boolean>();
  const [now, setNow] = useState(0);
  const uniBal = useBalances(me, "uni", busy);
  const baseBal = useBalances(me, "base", busy);

  // A clock for "final in about N s"; durations only, never a time of day.
  useEffect(() => {
    setNow(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    return () => clearInterval(timer);
  }, []);

  // Rescues already repaid when a set of loans is first read are not news; one repaid after that,
  // while the page is open, lights its row and the status tag until the visitor says they have
  // seen it. The first reading for each set of loans (the page opening, a wallet connecting)
  // only sets the baseline.
  const seen = useRef<{ key: string; ids: Set<string> } | null>(null);
  const [lit, setLit] = useState<string[]>([]);
  useEffect(() => {
    if (!reading) return;
    const repaid = reading.list.filter((r) => r.payout).map((r) => r.orderId);
    if (!seen.current || seen.current.key !== reading.key) {
      seen.current = { key: reading.key, ids: new Set(repaid) };
      return;
    }
    const fresh = repaid.filter((id) => !seen.current!.ids.has(id));
    if (fresh.length) {
      fresh.forEach((id) => seen.current!.ids.add(id));
      setLit((l) => [...l, ...fresh]);
    }
  }, [reading]);

  const reserveUnits = parseUnits(String(reserve), 6);
  useEffect(() => {
    if (!me) return setTwoTx(undefined);
    let on = true;
    needsApproval(me, reserveUnits)
      .then((v) => on && setTwoTx(v))
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [me, reserveUnits, busy]);

  const price = ourLoan ?? myLoan ?? null; // one market, one price: whichever loan read first
  const hasLoan = !!myLoan && myLoan.debt > 0n;
  const preview: Loan | null = hasLoan ? myLoan! : price ? testLoan(me ?? ("0x" as Address), price.oraclePrice, price.usd) : null;
  const feeBps = route.state?.directions["uni->base"]?.feeBps ?? ourPlan?.feeBps ?? 5;
  const bench = recorded?.benchmark ?? null;

  const planOn = !!myPlan?.active;
  // Not protected until Clearline has confirmed the reserve on Unichain: about finalityDelay, then a check.
  const finalIn = planOn && !myPlan!.confirmed && delay !== undefined ? Math.max(1, myPlan!.armedAt + delay - now) : planOn ? 0 : undefined;
  const steps = [!!me, hasLoan, planOn || !!opened, planOn && finalIn === 0];

  const valid = act > 1 && restore > act + 0.0001 && reserve >= 1;
  const shortUsdc = uniBal.usdc !== undefined && uniBal.usdc < reserveUnits;
  const noUniGas = uniBal.gas === 0n;
  const stopped = guard?.stopped;
  // Clearline's hub has to react too: out of lREACT, or paused, no release can be paid.
  const hubDown = route.state?.status === "closed";
  const cannot = stopped
    ? "Rescue is paused: the guard is out of funds for network fees."
    : hubDown
      ? `Rescue cannot act right now. ${route.state!.reason}`
      : null;

  const run = useCallback(
    async (flow: "loan" | "protect" | "cancel" | "test", action: (onStep: (step: string) => void) => Promise<void>) => {
      setError(null);
      setBusy({ flow, step: "Confirm in your wallet" });
      try {
        await action((step) => setBusy({ flow, step }));
      } catch (e) {
        setError(message(e));
      } finally {
        setBusy(null);
        rereadLoan();
        rereadPlan();
      }
    },
    [rereadLoan, rereadPlan],
  );

  const units = (
    <div className={s.units}>
      <Unit
        label="Reserve"
        value={reserve}
        format={(v) => String(v)}
        suffix="USDC"
        caption="held on Unichain Sepolia"
        step={STEP.reserve}
        limits={LIMITS.reserve}
        onChange={setReserve}
        disabled={planOn || !!busy}
      />
      <span className={s.join} aria-hidden="true">
        <ArrowRight />
      </span>
      <Unit
        label="Act below"
        value={act}
        format={fixed}
        caption="loan health; 1.00 is liquidation"
        step={STEP.act}
        limits={LIMITS.act}
        onChange={(v) => {
          setAct(v);
          if (restore <= v) setRestore(Math.round((v + 0.15) * 100) / 100);
        }}
        disabled={planOn || !!busy}
      />
      <span className={s.join} aria-hidden="true">
        <ArrowRight />
      </span>
      <Unit
        label="Restore to"
        value={restore}
        format={fixed}
        caption="loan health"
        step={STEP.restore}
        limits={LIMITS.restore}
        onChange={setRestore}
        disabled={planOn || !!busy}
      />
    </div>
  );

  const shownPlan = planOn ? { reserve: Number(myPlan!.remaining) / 1e6, act: myPlan!.trigger, restore: myPlan!.target } : { reserve, act, restore };

  return (
    <>
      <section className={`wrap ${w.band} ${s.band}`} aria-labelledby="rescue-title">
        <div className={s.head}>
          <div>
            <h1 id="rescue-title">Protect a loan with USDC on another chain.</h1>
            <p className={w.lead}>
              Your Morpho loan on Base Sepolia, repaid from your USDC on Unichain Sepolia about two seconds after it falls under your line.
            </p>
          </div>
          {hasLoan ? (
            <LoanBox title="Your loan, live" loan={myLoan!} borrower={me} guard={guard ?? null} live={live} lit={lit} onSeen={() => setLit([])} />
          ) : (
            <LoanBox
              title="Demo loan, live"
              loan={ourLoan ?? null}
              borrower={ours}
              demo
              guard={guard ?? null}
              live={live}
              lit={lit}
              onSeen={() => setLit([])}
            />
          )}
        </div>
        <ol className={s.steps} aria-label="Your progress">
          {["Connect", "Your loan", "Your plan", "Protected"].map((name, i) => (
            <li key={name} data-done={steps[i] || undefined} aria-current={!steps[i] && steps.slice(0, i).every(Boolean) ? "step" : undefined}>
              <span className={s.plate} aria-hidden="true">
                {i + 1}
              </span>
              <span className="track-voice">{name}</span>
              <span className="visually-hidden">{steps[i] ? ", done" : ", to do"}</span>
            </li>
          ))}
        </ol>
      </section>

      <RescueRace live={live} />

      <section className={`sheet ${w.work}`} aria-labelledby="plan-title">
        <div className={`wrap ${w.split}`}>
          <div>
            <h2 id="plan-title" className="track-voice">
              {planOn ? "Your plan, open" : "Your plan"}
            </h2>
            {planOn ? <PlanReadout plan={shownPlan} /> : units}
            <p className={s.sentence}>
              When your loan&rsquo;s health falls below <b>{fixed(shownPlan.act)}</b>, Clearline sends up to <b>{shownPlan.reserve} USDC</b> from
              Unichain Sepolia and repays it back to <b>{fixed(shownPlan.restore)}</b>. Cancel any time: what was not used comes back to you.
            </p>
            <YourLoan
              me={me}
              loan={hasLoan ? myLoan! : null}
              price={price}
              available={available}
              gas={baseBal.gas}
              busy={busy}
              onOpen={() => run("loan", (onStep) => openTestLoan(me!, price!.oraclePrice, onStep))}
            />
          </div>

          <div className={s.preview} aria-live="polite">
            <h3 className="track-voice">At the current price</h3>
            <p className={s.price}>{price ? `ETH ${usd(price.usd)}` : "Reading the price from Base Sepolia"}</p>
            {preview ? <Preview loan={preview} plan={shownPlan} feeBps={feeBps} mine={hasLoan} bench={bench} /> : null}

            {me && planOn ? (
              <Protected
                plan={myPlan!}
                loan={hasLoan ? myLoan! : null}
                finalIn={finalIn}
                busy={busy}
                onCancel={() => run("cancel", async () => void (await cancelPlan(me, myPlan!.standingId)))}
                onTest={() => run("test", (onStep) => borrowPastLine(me, myLoan!, myPlan!.trigger, onStep))}
              />
            ) : (
              <>
                {/* Until a wallet is connected, Connect stands in Protect's place. */}
                {me ? (
                  <button
                    type="button"
                    className={w.primary}
                    disabled={!!busy || !!cannot || !hasLoan || !valid || shortUsdc || noUniGas}
                    onClick={() =>
                      run("protect", async (onStep) => {
                        setOpened(await protect(me, reserveUnits, act, restore, onStep));
                      })
                    }
                  >
                    {busy?.flow === "protect" ? busy.step : "Protect"}
                  </button>
                ) : (
                  <ConnectButton className={`${w.primary} ${w.ink}`} />
                )}
                <p className={s.after}>
                  {cannot ??
                    (!me
                      ? (wallet.error ??
                        "Connect a wallet to read your loan and protect it: one transaction on Unichain Sepolia, two if your reserve needs approving.")
                      : !hasLoan
                        ? "Open a loan first: Protect needs a loan to repay."
                        : twoTx
                          ? "Two transactions on Unichain Sepolia: approve the reserve, then open the plan."
                          : "One transaction on Unichain Sepolia.")}
                </p>
                {hasLoan && shortUsdc ? (
                  <p className={s.after}>
                    You hold {formatUsdc(uniBal.usdc!)} USDC on Unichain Sepolia. <a href={USDC_FAUCET}>Get test USDC from Circle&rsquo;s faucet</a>.
                  </p>
                ) : null}
                {hasLoan && noUniGas ? (
                  <p className={s.after}>
                    No ETH for gas on Unichain Sepolia: <a href={LEGS.uni.gasFaucet}>get test ETH</a>.
                  </p>
                ) : null}
                {hasLoan && health(myLoan!) < act ? (
                  <p className={s.after}>
                    Your loan is already under {fixed(act)}: the first rescue starts about {delay ?? 60} s after the plan opens, once Clearline has
                    confirmed the reserve.
                  </p>
                ) : null}
              </>
            )}
            {opened && !planOn ? (
              <p className={s.after}>
                Plan opened. Waiting for Clearline to arm it on Reactive Network.{" "}
                <a href={txUrl("uni", opened.tx)} target="_blank" rel="noreferrer">
                  Opened <External size={14} />
                </a>
              </p>
            ) : null}
            {error ? (
              <p className={w.problem} role="alert">
                <Alert />
                <span>{error}</span>
                <button type="button" onClick={() => setError(null)}>
                  Dismiss
                </button>
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <History live={live} lit={lit} me={me} ours={ours} />
    </>
  );
}

/** One unit of the plan: edits in place, by its step buttons or a typed value. */
function Unit(props: {
  label: string;
  value: number;
  format: (v: number) => string;
  suffix?: string;
  caption: string;
  step: number;
  limits: readonly [number, number];
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const { label, value, format, suffix, caption, step, limits, onChange, disabled } = props;
  const [text, setText] = useState(format(value));
  useEffect(() => setText(format(value)), [value, format]);
  const nudge = (d: number) => onChange(Math.round(clamp(value + d, limits) * 100) / 100);
  return (
    <div className={s.unit}>
      <span className={w.label}>{label}</span>
      <label className={s.value}>
        <span className="visually-hidden">{label}</span>
        <input
          inputMode="decimal"
          value={text}
          size={Math.max(1, text.length)}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const v = Number(text);
            if (Number.isFinite(v) && v > 0) onChange(Math.round(clamp(v, limits) * 100) / 100);
            else setText(format(value));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "ArrowUp") {
              e.preventDefault();
              nudge(step);
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              nudge(-step);
            }
          }}
        />
        {suffix ? <span>{suffix}</span> : null}
      </label>
      <span className={s.caption}>{caption}</span>
      <span className={s.nudge}>
        <button type="button" onClick={() => nudge(-step)} disabled={disabled || value <= limits[0]} aria-label={`${label} down`}>
          <Minus size={18} />
        </button>
        <button type="button" onClick={() => nudge(step)} disabled={disabled || value >= limits[1]} aria-label={`${label} up`}>
          <Plus size={18} />
        </button>
      </span>
    </div>
  );
}

function PlanReadout({ plan }: { plan: { reserve: number; act: number; restore: number } }) {
  return (
    <div className={s.units} data-readout="true">
      <div className={s.unit}>
        <span className={w.label}>Reserve left</span>
        <span className={s.fixed}>
          {plan.reserve.toFixed(2)} <small>USDC</small>
        </span>
        <span className={s.caption}>held on Unichain Sepolia</span>
      </div>
      <span className={s.join} aria-hidden="true">
        <ArrowRight />
      </span>
      <div className={s.unit}>
        <span className={w.label}>Act below</span>
        <span className={s.fixed}>{fixed(plan.act)}</span>
        <span className={s.caption}>loan health</span>
      </div>
      <span className={s.join} aria-hidden="true">
        <ArrowRight />
      </span>
      <div className={s.unit}>
        <span className={w.label}>Restore to</span>
        <span className={s.fixed}>{fixed(plan.restore)}</span>
        <span className={s.caption}>loan health</span>
      </div>
    </div>
  );
}

function Preview(props: {
  loan: Loan;
  plan: { reserve: number; act: number; restore: number };
  feeBps: number;
  mine: boolean;
  bench: { count: number; median: number; fastest: number } | null;
}) {
  const { loan, plan, feeBps, mine, bench } = props;
  const now = health(loan);
  const starts = priceAtHealth(loan, plan.act);
  const atStart = now < plan.act ? loan.oraclePrice : oracleAt(loan, starts);
  const { repaid } = releaseFor(loan, plan.restore, feeBps, atStart);
  return (
    <dl className={s.readout}>
      <dt>{mine ? "Your loan’s health" : "A test loan’s health"}</dt>
      <dd className={s.big}>{fixed(now)}</dd>
      <dt>A rescue starts if ETH falls to</dt>
      <dd>{now < plan.act ? "Now: it is under the line" : usd(starts)}</dd>
      <dt>It would repay about</dt>
      <dd>{formatUsdcCents(repaid)} USDC</dd>
      {bench ? (
        <>
          <dt>Measured on testnet</dt>
          <dd>
            <span className={s.time}>{bench.median.toFixed(1)}&nbsp;s</span>
          </dd>
          <dd className={s.full}>
            Median of {bench.count} live rescues, from the event that broke the line to the repayment, in Base blocks. Fastest {bench.fastest.toFixed(1)}&nbsp;s.
          </dd>
        </>
      ) : null}
      {!mine ? <dd className={s.full}>For the test loan you can open here.</dd> : null}
    </dl>
  );
}

function Protected(props: {
  plan: Plan;
  loan: Loan | null;
  finalIn?: number;
  busy: { flow: string; step: string } | null;
  onCancel: () => void;
  onTest: () => void;
}) {
  const { plan, loan, finalIn, busy, onCancel, onTest } = props;
  const spent = plan.remaining === 0n;
  // Once protected, the visitor can test it: borrow just past the line and watch the reserve repay it.
  const more = loan ? borrowPast(loan, plan.trigger) : 0n;
  const testable = !plan.inFlight && !spent && !finalIn && loan !== null && more > 0n;
  return (
    <div className={s.state}>
      {plan.inFlight ? (
        <p className={s.status} data-kind="live">
          A rescue is under way: the repayment lands on Base Sepolia in seconds.
        </p>
      ) : spent ? (
        <p className={s.status} data-kind="warn">
          Reserve used up. Cancel to close the plan, then open a new one with a fresh reserve.
        </p>
      ) : finalIn ? (
        <p className={s.status} data-kind="warn">
          Protected in about {finalIn} s: Clearline releases a reserve only once Unichain Sepolia has confirmed it, after it is final.
        </p>
      ) : (
        <p className={s.status}>Protected. The guard watches your loan from here.</p>
      )}
      {testable ? (
        <>
          <p className={s.sentence}>
            Test it: borrow {formatUsdc(more)} USDC more and your loan&rsquo;s health falls just under {fixed(plan.trigger)}. The guard sees the
            borrow, and your reserve on Unichain repays the loan on Base about a second later.
          </p>
          <button type="button" className={w.primary} onClick={onTest} disabled={!!busy}>
            {busy?.flow === "test" ? busy.step : "Borrow past my line"}
          </button>
        </>
      ) : null}
      <button type="button" className={w.secondary} onClick={onCancel} disabled={!!busy}>
        {busy?.flow === "cancel" ? busy.step : "Cancel the plan"}
      </button>
    </div>
  );
}

function YourLoan(props: {
  me?: Address;
  loan: Loan | null;
  price: Loan | null;
  available?: bigint;
  gas?: bigint;
  busy: { flow: string; step: string } | null;
  onOpen: () => void;
}) {
  const { me, loan, price, available, gas, busy, onOpen } = props;
  if (!me) {
    return (
      <p className={s.loan}>
        <span className={w.label}>Your loan</span>
        Connect a wallet to read your loan on our Morpho market, or to open a small test loan there if you have none.
      </p>
    );
  }
  if (loan) {
    return (
      <p className={s.loan}>
        <span className={w.label}>Your loan</span>
        {formatUsdc(loan.debt)} USDC borrowed against {Number(formatEther(loan.collateral)).toFixed(4)} WETH on our Morpho market, health{" "}
        {fixed(health(loan))}.
      </p>
    );
  }
  const borrow = price ? testBorrow(price.oraclePrice) : 0n;
  const dry = available !== undefined && available < borrow;
  const poor = gas !== undefined && gas < TEST_GAS;
  return (
    <div className={s.loan}>
      <span className={w.label}>Your loan</span>
      <p>
        No loan on our Morpho market yet. A test loan supplies 0.005 ETH as collateral and borrows {formatUsdc(borrow)} USDC, four transactions on
        Base Sepolia.
      </p>
      <button type="button" className={w.secondary} onClick={onOpen} disabled={!price || dry || poor || !!busy}>
        {busy?.flow === "loan" ? busy.step : "Open a test loan"}
      </button>
      {dry ? <p className={s.after}>Our test market has {formatUsdc(available!)} USDC left to lend; check back soon.</p> : null}
      {poor ? (
        <p className={s.after}>
          It needs about 0.0052 ETH on Base Sepolia. <a href={LEGS.base.gasFaucet}>Get test ETH</a>.
        </p>
      ) : null}
    </div>
  );
}

/** A protected loan, read live: the visitor's once they have one, else our demo loan. Its health
 *  and its last rescue; the demo falls back to its recorded rescue. */
function LoanBox(props: {
  title: string;
  loan: Loan | null;
  borrower?: Address;
  demo?: boolean;
  guard: GuardState | null;
  live?: LiveRescue[];
  lit: string[];
  onSeen: () => void;
}) {
  const { title, loan, borrower, demo, guard, live, lit, onSeen } = props;
  const latest = live?.find((r) => !!borrower && r.borrower.toLowerCase() === borrower.toLowerCase() && r.payout);
  // In Base blocks (200 ms) when they are known, as the replay below counts it; whole-second block timestamps
  // otherwise, which can round 1.8 s up to 2.
  const last = latest
    ? {
        seconds: latest.blocks !== undefined ? (latest.blocks * 0.2).toFixed(1) : latest.seconds,
        repaid: latest.repaid !== undefined ? formatUsdc(latest.repaid) : undefined,
        tx: latest.payout!,
      }
    : demo && recorded?.rescues[0]
      ? { seconds: recorded.rescues[0].seconds, repaid: recorded.rescues[0].repaid.toString(), tx: recorded.rescues[0].payout }
      : null;
  return (
    <div className={s.ours} aria-live="polite">
      <div className={s.oursHead}>
        <span className="track-voice">{title}</span>
        {lit.length ? (
          <button type="button" className={s.tag} onClick={onSeen}>
            Rescued just now <span className="visually-hidden">, mark as seen</span>
          </button>
        ) : null}
      </div>
      <p className={s.health}>
        <span>{loan ? fixed(health(loan)) : "–"}</span>
        <small>health</small>
      </p>
      <dl className={s.oursFacts}>
        {last ? (
          <>
            <dt>Last rescue</dt>
            <dd>
              {last.seconds !== undefined ? <span className={s.timeTrack}>{last.seconds} s</span> : null}
              {last.repaid ? ` repaid ${last.repaid} USDC` : ""}{" "}
              <a href={txUrl("base", last.tx)} target="_blank" rel="noreferrer">
                Repaid <External size={14} />
              </a>
            </dd>
          </>
        ) : (
          <>
            <dt>Last rescue</dt>
            <dd>None yet</dd>
          </>
        )}
        {guard?.stopped ? (
          <>
            <dt>Rescues</dt>
            <dd>
              <span className={s.lamp} data-status="closed" aria-hidden="true" />
              Paused: the guard is out of funds for network fees
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

function History({ live, lit, me, ours }: { live?: LiveRescue[]; lit: string[]; me?: Address; ours?: Address }) {
  const first = recorded?.rescues ?? [];
  const rows = [
    ...(live ?? []).map((r) => ({
      key: r.orderId,
      // a wallet may report its address in lower case; logs carry it checksummed
      whose: same(r.borrower, me) ? "Yours" : same(r.borrower, ours) ? "Demo" : "A loan",
      seconds: r.seconds,
      repaid: r.repaid !== undefined ? formatUsdc(r.repaid) : undefined,
      trigger: r.trigger,
      release: r.release,
      payout: r.payout,
    })),
    // A recorded rescue also read live is listed once.
    ...first.filter((r) => !(live ?? []).some((l) => l.release?.toLowerCase() === r.release.toLowerCase())).map((r) => ({
      key: r.release,
      whose: "Demo",
      seconds: r.seconds as number | undefined,
      repaid: r.repaid.toString(),
      trigger: r.trigger.tx as Hex | undefined,
      release: r.release as Hex,
      payout: r.payout as Hex | undefined,
    })),
  ];
  return (
    <section className={`sheet ${w.work}`} aria-labelledby="rescues-title">
      <div className="wrap">
        <h2 id="rescues-title" className="track-voice">
          Rescues
        </h2>
        <p className={w.note}>Every rescue we can read, newest first. Seconds are by block timestamps.</p>
        <div className={w.scroll} style={{ marginTop: "1rem" }}>
          <table className={w.table}>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Loan</th>
                <th scope="col">Repaid</th>
                <th scope="col">Transactions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className={lit.includes(r.key) ? s.lit : undefined}>
                  <td className={s.secs}>{r.seconds !== undefined ? `${r.seconds} s` : "–"}</td>
                  <td>{r.whose}</td>
                  <td>{r.repaid ? `${r.repaid} USDC` : "Landing"}</td>
                  <td>
                    <ul className={track.links}>
                      {r.trigger ? (
                        <li>
                          <a href={txUrl("base", r.trigger)} target="_blank" rel="noreferrer">
                            Line broken <External size={14} />
                          </a>
                        </li>
                      ) : null}
                      <li>
                        <a href={txUrl("lasna", r.release)} target="_blank" rel="noreferrer">
                          Guard and release <External size={14} />
                        </a>
                      </li>
                      {r.payout ? (
                        <li>
                          <a href={txUrl("base", r.payout)} target="_blank" rel="noreferrer">
                            Repaid <External size={14} />
                          </a>
                        </li>
                      ) : null}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
