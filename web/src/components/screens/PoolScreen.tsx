"use client";

import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { LEGS, txUrl, type LegKey } from "@/lib/config";
import { stepLabel } from "@/lib/flows";
import { bpsPercent, formatUsdc, formatUsdcCents, parseUsdc, shortHash } from "@/lib/format";
import { ago } from "@/lib/live";
import { useLpActivity, type LpAction, type LpLive } from "@/lib/lpActivity";
import { deposit, depositState, followWithdrawal, readPosition, requestWithdrawal, type LpPosition, type PoolPhase } from "@/lib/pool";
import { flow } from "@/lib/recorded";
import { refreshRoute, useRoute } from "@/lib/route";
import { explain, SendError } from "@/lib/transfer";
import { connect, switchTo, useWallet, walletClient } from "@/lib/wallet";
import { Alert, External } from "../Icons";
import rs from "../ResultsSheet.module.css";
import { Lane } from "../track/Lane";
import { Ruler } from "../track/Ruler";
import track from "../track/track.module.css";
import w from "../work.module.css";
import p from "./PoolScreen.module.css";

type Mode = "deposit" | "withdraw";
type Result = { tone: "done" | "waiting"; text: string; tx?: { chain: LegKey; hash: Hex } };

const BUTTON: Record<PoolPhase | "idle" | "connecting", string> = {
  idle: "",
  connecting: "Connecting",
  approving: "Approve in wallet",
  depositing: "Confirm deposit",
  requesting: "Confirm withdrawal",
  crediting: "Waiting for shares",
  paying: "Paying out",
};

/** A tidy upper end for the liquidity scale: 1, 2 or 5 times a power of ten. */
function niceCeil(value: number): number {
  if (value <= 0) return 10;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((m) => m * power).find((v) => v >= value) ?? 10 * power;
}

const usd = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** What happened, in the contracts' words, for one deposit or withdrawal. */
function what(a: LpAction): string {
  const on = LEGS[a.chain].name;
  if (a.kind === "deposit") {
    if (a.state === "shares") return `Deposit on ${on}, now shares`;
    if (a.state === "dropped") return `Deposit on ${on}, gone at confirmation`;
    return `Deposit on ${on}, confirming`;
  }
  const line = a.waited ? ", waited in line" : "";
  if (a.state === "paid") return `Withdrawal on ${on}${line}, paid`;
  if (a.state === "waiting") return `Withdrawal on ${on}, waiting in line`;
  if (a.state === "paying") return `Withdrawal on ${on}${line}, paying`;
  if (a.state === "cancelled") return `Withdrawal on ${on}, cancelled, shares back`;
  return `Withdrawal on ${on}, not paid, shares back`;
}

/** The seconds a finished action took, and what they measure; or what it is waiting for. */
function timing(a: LpAction): { seconds?: number; note: string; waiting?: string } {
  if (a.seconds !== undefined) return { seconds: a.seconds, note: a.kind === "deposit" ? "deposit to shares" : "request to payout" };
  if (a.state === "confirming") return { note: "", waiting: "Confirming" };
  if (a.state === "waiting") return { note: "", waiting: "In line" };
  if (a.state === "paying") return { note: "", waiting: "Paying" };
  return { note: "" };
}

/** One link per row: the payout or confirmation once there is one, else the deposit or request. */
function Tx({ chain, hash }: { chain: LegKey; hash?: Hex }) {
  if (!hash) return <span>–</span>;
  return (
    <a href={txUrl(chain, hash)} target="_blank" rel="noreferrer">
      View <External size={14} />
    </a>
  );
}

/** The latest deposits and withdrawals, read from the hub every few seconds. */
function LiveSheet({ live }: { live?: LpLive }) {
  const previous = useRef<Map<string, string>>(undefined);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 5_000);
    return () => clearInterval(timer);
  }, []);

  // A row that appears or changes after the first read flashes once, then keeps a tint.
  useEffect(() => {
    if (!live) return;
    const before = previous.current;
    if (before) {
      const changed = live.actions.filter((a) => before.get(a.key) !== a.state).map((a) => a.key);
      if (changed.length) setFresh((f) => new Set([...f, ...changed]));
    }
    previous.current = new Map(live.actions.map((a) => [a.key, a.state]));
  }, [live]);

  return (
    <section className={`sheet ${rs.sheet}`} aria-labelledby="live-title">
      <div className="wrap">
        <div className={rs.head}>
          <h2 id="live-title" className="track-voice">
            Live
          </h2>
          <p>Deposits and withdrawals, read live from the chains. Seconds are on each chain&apos;s own clock.</p>
        </div>
        {!live ? (
          <p className={p.reading}>Reading the hub</p>
        ) : live.actions.length === 0 ? (
          <p className={p.reading}>No deposits or withdrawals lately.</p>
        ) : (
          <div className={rs.scroll}>
            <table className={rs.table}>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col" className={rs.route}>
                    What
                  </th>
                  <th scope="col">What</th>
                  <th scope="col">USDC</th>
                  <th scope="col">When</th>
                  <th scope="col">
                    <span className="visually-hidden">Transaction</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {live.actions.map((a) => {
                  const t = timing(a);
                  const amount = a.amount !== undefined ? usd(a.amount) : a.shares !== undefined ? `${usd(a.shares)} shares` : "–";
                  return (
                    <tr key={a.key} className={p.arrived} data-new={fresh.has(a.key) || undefined}>
                      <td className={rs.time}>
                        {t.seconds !== undefined ? (
                          <>
                            {t.seconds} s<small className={rs.how}>{t.note}</small>
                          </>
                        ) : (
                          <span className={p.waiting}>{t.waiting ?? "–"}</span>
                        )}
                      </td>
                      <td className={rs.route}>
                        {what(a)}, {amount}
                        {a.amount !== undefined ? " USDC" : ""}
                        {a.startTs ? `, ${ago(a.startTs, now)}` : ""}
                      </td>
                      <td className={rs.wide}>{what(a)}</td>
                      <td className={rs.wide}>
                        {amount}
                        {a.fee ? <small className={p.fee}>fee {a.fee.toFixed(4)} kept by the pool</small> : null}
                      </td>
                      <td className={rs.wide}>{a.startTs ? ago(a.startTs, now) : "–"}</td>
                      <td className={rs.tx}>
                        <Tx chain={a.chain} hash={a.endTx ?? a.startTx} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

/** The recorded withdrawal that waited on a short Unichain, on the chains' own clocks. */
function WaitedThenPaid() {
  const f = flow("lpwait");
  if (!f?.measured) return null;
  const at = (prefix: string) => f.steps.find((s) => s.label.startsWith(prefix));
  const requested = at("WithdrawalRequested");
  const opened = at("OrderOpened");
  const delivered = at("Delivered");
  const settled = at("Settled");
  const paid = at("LpPaid");
  if (!requested || !opened || !delivered || !settled || !paid) return null;
  const span = 20;
  const vars = (v: Record<string, number>) => v as unknown as React.CSSProperties;

  return (
    <section aria-labelledby="waited-title">
      <div className={`wrap ${w.band}`}>
        <h2 id="waited-title" style={{ fontSize: "var(--step-3)" }}>
          Waited in line, paid {f.measured.seconds} s after liquidity arrived
        </h2>
        <p className={w.lead}>
          Recorded on testnet: an LP&apos;s withdrawal waited on a short Unichain Sepolia and was paid {f.measured.seconds} s after a transfer&apos;s escrow settled there, by Unichain&apos;s block timestamps.
        </p>
      </div>
      <div className={track.field} style={{ "--span": span } as React.CSSProperties}>
        <Ruler span={span} step={5} />
        <ol className={track.lanes} data-last="true">
          <Lane number={1} name={LEGS.uni.name} detail={<span>The LP&apos;s withdrawal</span>}>
            <div className={track.run} data-landed="true" style={vars({ "--t": paid.t, "--until": paid.t })}>
              <span
                className={p.tick}
                data-place="above"
                data-label="Withdrawal requested"
                data-short="Asked"
                style={vars({ "--at": requested.t })}
              />
              <span
                className={p.tick}
                data-place="above"
                data-label="Transfer to Base opened"
                data-short="Opened"
                style={vars({ "--at": opened.t })}
              />
              <span className={p.measured} style={vars({ "--from": settled.t, "--until": paid.t })} />
              <span
                className={p.tick}
                data-place="below"
                data-side="left"
                data-label="Escrow settled"
                data-short="Settled"
                style={vars({ "--at": settled.t })}
              />
              <span className={track.finish} />
              <span className={`${track.mark} ${p.raceMark}`}>
                <b>{f.measured.seconds} s</b>
                <span className={track.wideOnly}>settled to paid</span>
                <span className={track.narrowOnly}>to paid</span>
              </span>
            </div>
          </Lane>
          <Lane number={2} name={LEGS.base.name} detail={<span>The transfer that freed liquidity</span>}>
            <div className={track.run}>
              <span className={p.tick} data-place="above" data-label="Transfer paid" data-short="Paid" style={vars({ "--at": delivered.t })} />
            </div>
          </Lane>
        </ol>
        <div className={`wrap ${p.steps}`}>
          <ul className={track.links} aria-label="The recorded withdrawal: transactions">
            {f.steps.map((s, k) => (
              <li key={k}>
                <a href={txUrl(s.chain, s.tx)} target="_blank" rel="noreferrer" title={s.label}>
                  {s.chain === "lasna" ? "" : `+${s.t} s `}
                  {stepLabel(s.label)} <External size={14} />
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

export function PoolScreen() {
  const route = useRoute();
  const wallet = useWallet();
  const state = route.state;
  const [mode, setMode] = useState<Mode>("deposit");
  const [chain, setChain] = useState<LegKey>("base");
  const [text, setText] = useState("1");
  const [phase, setPhase] = useState<PoolPhase | "idle" | "connecting">("idle");
  const [error, setError] = useState<SendError>();
  const [result, setResult] = useState<Result>();
  const [position, setPosition] = useState<LpPosition>();
  const [bump, setBump] = useState(0);
  const live = useLpActivity(8, 12_000, bump);

  useEffect(() => {
    if (!wallet.address) return setPosition(undefined);
    let on = true;
    const read = () =>
      readPosition(wallet.address!)
        .then((p) => on && setPosition(p))
        .catch(() => {});
    void read();
    const timer = setInterval(read, 8_000);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [wallet.address, result]);

  const amount = parseUsdc(text);
  const busy = phase !== "idle";
  const pool = state?.pool;
  const free = { base: state?.directions["uni->base"].freeLiquidity, uni: state?.directions["base->uni"].freeLiquidity };
  const feeInto = { base: state?.directions["uni->base"].feeBps, uni: state?.directions["base->uni"].feeBps };
  const max = pool ? Number(pool.base > pool.uni ? pool.base : pool.uni) / 1e6 : 0;
  // Leave room after the longer bar for its label.
  const span = niceCeil(max * 1.6);
  const price = pool && pool.totalShares > 0n ? Number(pool.totalAssets) / Number(pool.totalShares) : undefined;

  const sharesFor = (usdc: bigint) => {
    if (!position || position.totalAssets === 0n) return 0n;
    const shares = (usdc * position.totalShares + position.totalAssets - 1n) / position.totalAssets;
    return shares > position.shares ? position.shares : shares;
  };

  async function submit() {
    if (amount === undefined) return;
    setError(undefined);
    setResult(undefined);
    const leg = LEGS[chain];
    try {
      setPhase("connecting");
      if (!(await connect())) return setPhase("idle");
      await switchTo(leg);
      const client = await walletClient(leg);
      if (mode === "deposit") {
        const { tx, depositId } = await deposit(client, chain, amount, setPhase);
        setBump((b) => b + 1);
        setPhase("crediting");
        // Shares are minted once the hub has confirmed the deposit on its chain, after finalityDelay.
        const deadline = Date.now() + ((state?.finalityDelay ?? 60) + 60) * 1000;
        let credit: Awaited<ReturnType<typeof depositState>> = "unseen";
        while (credit !== "credited" && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2_000));
          credit = await depositState(chain, depositId).catch(() => credit);
        }
        setResult(
          credit === "credited"
            ? {
                tone: "done",
                text: `Deposited ${formatUsdc(amount)} USDC on ${leg.name}. ${leg.name} confirmed it, and your shares are minted.`,
                tx: { chain, hash: tx },
              }
            : {
                tone: "waiting",
                text: `Deposited on ${leg.name}. Your shares are minted once ${leg.name} confirms the deposit; check back shortly.`,
                tx: { chain, hash: tx },
              },
        );
      } else {
        const shares = sharesFor(amount);
        if (shares === 0n) throw new SendError("You hold no shares in the pool.");
        setPhase("requesting");
        // The fee shown now is the most this withdrawal will pay; above it, the hub returns the shares.
        const { tx, requestId, block } = await requestWithdrawal(client, chain, shares, feeInto[chain] ?? 0);
        setPhase("paying");
        const outcome = await followWithdrawal(chain, wallet.address!, requestId, block);
        if (!outcome)
          setResult({ tone: "waiting", text: "Requested. The payout has not been seen yet; check back shortly.", tx: { chain, hash: tx } });
        else if (outcome.state === "paid")
          setResult({ tone: "done", text: `Paid ${formatUsdc(outcome.amount)} USDC on ${leg.name}.`, tx: { chain, hash: outcome.tx } });
        else if (outcome.state === "queued")
          setResult({ tone: "waiting", text: `Queued on ${leg.name}: it pays as soon as liquidity is free.`, tx: { chain, hash: outcome.tx } });
        else if (outcome.state === "waiting")
          setResult({
            tone: "waiting",
            text: `Waiting in line on ${leg.name}: it is paid the moment liquidity frees up there. Your shares keep earning meanwhile.`,
            tx: { chain, hash: tx },
          });
        else if (outcome.state === "cancelled")
          setResult({ tone: "waiting", text: `Not paid: the fee on ${leg.name} rose above the one you saw. Your shares are back.` });
        else setResult({ tone: "waiting", text: `Not approved. ${outcome.reason} Your shares are unchanged.` });
      }
      void refreshRoute();
      setBump((b) => b + 1);
    } catch (e) {
      setError(explain(e, chain));
    } finally {
      setPhase("idle");
    }
  }

  const label = busy ? BUTTON[phase] : mode === "deposit" ? `Deposit on ${LEGS[chain].name}` : `Withdraw on ${LEGS[chain].name}`;
  const share = position && position.totalShares > 0n ? Number((position.shares * 10_000n) / position.totalShares) / 100 : 0;

  return (
    <>
      <section className={`wrap ${w.band}`} aria-labelledby="pool-title">
        <div className={p.head}>
          <div>
            <h1 id="pool-title">Pool</h1>
            <p className={w.lead}>
              Every instant transfer is paid from this pool. Liquidity providers deposit USDC on either chain and earn the fee on every transfer and
              every withdrawal. The hub, the one contract that sees both chains, keeps the shares.
            </p>
          </div>
          <dl className={p.figures} aria-label="The pool, read live">
            <div>
              <dt>In the pool</dt>
              <dd>
                {pool ? formatUsdcCents(pool.totalAssets) : "–"}
                <small>USDC</small>
              </dd>
            </div>
            <div>
              <dt>One share</dt>
              <dd>
                {price !== undefined ? price.toFixed(4) : "–"}
                <small>USDC</small>
              </dd>
            </div>
            <div>
              <dt>Confirming</dt>
              <dd>
                {live ? formatUsdcCents(live.pending) : "–"}
                <small>USDC</small>
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <section className={track.field} style={{ "--span": span } as React.CSSProperties} aria-labelledby="liquidity-title">
        <h2 id="liquidity-title" className="visually-hidden">
          Liquidity on each chain
        </h2>
        <Ruler span={span} step={span / 5} unit="USDC" />
        <ol className={track.lanes} data-last="true">
          {(["base", "uni"] as const).map((key, i) => {
            const held = pool ? Number(pool[key]) / 1e6 : 0;
            const waiting = live?.waiting[key] ?? 0;
            return (
              <Lane
                key={key}
                number={i + 1}
                name={LEGS[key].name}
                detail={
                  <>
                    <span>
                      {free[key] !== undefined ? `${formatUsdcCents(free[key]!)} free. ` : ""}
                      {feeInto[key] !== undefined ? `Fee in: ${bpsPercent(feeInto[key]!)}` : "Reading"}
                    </span>
                    {waiting > 0 ? <span className={p.line}>{waiting} waiting to withdraw</span> : null}
                  </>
                }
              >
                <div className={track.run} data-landed="true" style={{ "--t": held, "--until": held } as React.CSSProperties}>
                  <span className={track.bar} />
                  <span className={track.mark} style={{ color: "var(--paint)" }}>
                    <b style={{ fontSize: "2.5rem" }}>{pool ? formatUsdcCents(pool[key]) : "–"}</b>
                    <span style={{ fontSize: "1.25rem" }}>USDC</span>
                  </span>
                </div>
              </Lane>
            );
          })}
        </ol>
      </section>

      <LiveSheet live={live} />

      <WaitedThenPaid />

      <section className={`sheet ${w.work}`} aria-labelledby="provide-title">
        <div className="wrap">
          <h2 id="provide-title">Provide liquidity</h2>
        </div>
        <div className={`wrap ${w.split}`}>
          <form
            className={w.fields}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className={w.segmented} role="group" aria-label="Deposit or withdraw">
              {(["deposit", "withdraw"] as const).map((m) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} disabled={busy}>
                  {m === "deposit" ? "Deposit" : "Withdraw"}
                </button>
              ))}
            </div>
            <div className={w.field}>
              <span className={w.label}>{mode === "deposit" ? "Deposit on" : "Be paid on"}</span>
              <div className={w.segmented} role="group" aria-label="Chain">
                {(["base", "uni"] as const).map((key) => (
                  <button key={key} type="button" aria-pressed={chain === key} onClick={() => setChain(key)} disabled={busy}>
                    {LEGS[key].name}
                  </button>
                ))}
              </div>
            </div>
            <label className={w.field}>
              <span className={w.label}>Amount</span>
              <span className={w.input}>
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  disabled={busy}
                />
                <span>USDC</span>
              </span>
            </label>
            {mode === "withdraw" && position && position.value > 0n ? (
              <button
                type="button"
                className={w.secondary}
                style={{ width: "fit-content" }}
                onClick={() => setText(formatUsdc(position.value).replace(/,/g, ""))}
                disabled={busy}
              >
                Withdraw all, {formatUsdcCents(position.value)} USDC
              </button>
            ) : null}
            <button
              type="submit"
              className={`${w.primary} ${w.ink}`}
              disabled={busy || amount === undefined || state?.status === "closed" || wallet.status !== "connected"}
            >
              {label}
            </button>
            {wallet.status !== "connected" ? (
              <div className={w.connectRow}>
                <button type="button" className={w.secondary} onClick={() => void connect()} disabled={wallet.status === "connecting"}>
                  {wallet.status === "connecting" ? "Connecting" : "Connect a wallet"}
                </button>
                <small>{wallet.error ?? `${mode === "deposit" ? "Deposit" : "Withdraw"} works once a wallet is connected.`}</small>
              </div>
            ) : null}
            {mode === "deposit" ? (
              <p className={w.note}>
                Two transactions the first time on each chain: an approval, then the deposit. Your deposit can pay transfers on {LEGS[chain].name} at
                once, and becomes shares once {LEGS[chain].name} confirms it, about a minute later.
              </p>
            ) : (
              <p className={w.note}>
                Fee {feeInto[chain] !== undefined ? bpsPercent(feeInto[chain]!) : "–"}, the same a transfer into {LEGS[chain].name} pays now; it stays
                in the pool, and this is the most you will pay. If {LEGS[chain].name} is short, your withdrawal waits in line and is paid the moment
                liquidity frees up there.
              </p>
            )}
            {error ? (
              <p className={w.problem} role="alert">
                <Alert />
                <span>
                  {error.message}{" "}
                  {error.recovery ? (
                    <a href={error.recovery.href} target="_blank" rel="noreferrer">
                      {error.recovery.label}
                    </a>
                  ) : null}
                </span>
                <button type="button" onClick={() => setError(undefined)}>
                  Dismiss
                </button>
              </p>
            ) : null}
            {result ? (
              <p
                className={result.tone === "done" ? w.note : w.wait}
                role="status"
                style={result.tone === "done" ? { color: "var(--ink)", fontWeight: 700, fontSize: "var(--step-0)" } : undefined}
              >
                {result.text}{" "}
                {result.tx ? (
                  <a href={txUrl(result.tx.chain, result.tx.hash)} target="_blank" rel="noreferrer">
                    Transaction <External size={14} />
                  </a>
                ) : null}
              </p>
            ) : null}
          </form>

          <dl className={w.facts}>
            <dt>Your share</dt>
            <dd>
              {position ? (
                <>
                  <span className={w.big}>{formatUsdcCents(position.value)} USDC</span>
                  <small>{share > 0 ? `${share}% of the pool` : "No deposit yet"}</small>
                </>
              ) : wallet.status === "connected" ? (
                "Reading"
              ) : (
                <>
                  Not connected
                  <small>Connect a wallet to see your share.</small>
                </>
              )}
            </dd>
            <dt>You earn</dt>
            <dd>
              The fee on every transfer and every rescue, and on other LPs&apos; withdrawals, in proportion to your share.
              <small>
                5 bps while the pool is balanced. Up to 40 bps into a chain that is running low, as little as 1 bp out of a chain holding more than
                its share.
              </small>
            </dd>
          </dl>
        </div>
        <div className="wrap">
          <details className={w.details}>
            <summary>Details</summary>
            <dl className={w.facts}>
              <dt>Withdrawing</dt>
              <dd>
                On either chain, at the fee of a transfer into it.
                <small>
                  So moving money between chains through the pool costs what a transfer costs. Liquidity promised to transfers in flight is never paid
                  to an LP; a withdrawal that does not fit waits in line, first come, first served, and you can cancel it. The last LP out pays no
                  fee.
                </small>
              </dd>
              <dt>Risk</dt>
              <dd>
                Testnet only, unaudited.
                <small>
                  Transfers are paid before the origin chain is final, up to a limit. If a deposit were reorganized away after a payout, the loss is
                  shared by every share, and instant payouts from that chain stop until the operator resumes them. Held transfers and LP deposits are
                  checked on their chain first.
                </small>
              </dd>
            </dl>
          </details>
        </div>
      </section>
    </>
  );
}
