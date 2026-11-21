"use client";

import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { LEGS, txUrl, type LegKey } from "@/lib/config";
import { bpsPercent, formatUsdc, formatUsdcCents, parseUsdc } from "@/lib/format";
import { deposit, depositState, followWithdrawal, readPosition, requestWithdrawal, type LpPosition, type PoolPhase } from "@/lib/pool";
import { refreshRoute, useRoute } from "@/lib/route";
import { explain, SendError } from "@/lib/transfer";
import { connect, switchTo, useWallet, walletClient } from "@/lib/wallet";
import { Alert, External } from "../Icons";
import { Lane } from "../track/Lane";
import { Ruler } from "../track/Ruler";
import track from "../track/track.module.css";
import w from "../work.module.css";

type Mode = "deposit" | "withdraw";
type Result = { tone: "done" | "waiting"; text: string; tx?: { chain: LegKey; hash: Hex } };

const BUTTON: Record<PoolPhase | "idle" | "connecting", string> = {
  idle: "",
  connecting: "Connecting",
  approving: "Approve in wallet",
  depositing: "Confirm deposit",
  requesting: "Confirm withdrawal",
  crediting: "Crediting shares",
  paying: "Paying out",
};

/** A tidy upper end for the liquidity scale: 1, 2 or 5 times a power of ten. */
function niceCeil(value: number): number {
  if (value <= 0) return 10;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((m) => m * power).find((v) => v >= value) ?? 10 * power;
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

  useEffect(() => {
    if (!wallet.address) return setPosition(undefined);
    let live = true;
    const read = () => readPosition(wallet.address!).then((p) => live && setPosition(p)).catch(() => {});
    void read();
    const timer = setInterval(read, 8_000);
    return () => {
      live = false;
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
            ? { tone: "done", text: `Deposited ${formatUsdc(amount)} USDC on ${leg.name}. ${leg.name} confirmed it, and your shares are minted.`, tx: { chain, hash: tx } }
            : { tone: "waiting", text: `Deposited on ${leg.name}. Your shares are minted once ${leg.name} confirms the deposit; check back shortly.`, tx: { chain, hash: tx } },
        );
      } else {
        const shares = sharesFor(amount);
        if (shares === 0n) throw new SendError("You hold no shares in the pool.");
        setPhase("requesting");
        // The fee shown now is the most this withdrawal will pay; above it, the hub returns the shares.
        const { tx, requestId, block } = await requestWithdrawal(client, chain, shares, feeInto[chain] ?? 0);
        setPhase("paying");
        const outcome = await followWithdrawal(chain, wallet.address!, requestId, block);
        if (!outcome) setResult({ tone: "waiting", text: "Requested. The payout has not been seen yet; check back shortly.", tx: { chain, hash: tx } });
        else if (outcome.state === "paid") setResult({ tone: "done", text: `Paid ${formatUsdc(outcome.amount)} USDC on ${leg.name}.`, tx: { chain, hash: outcome.tx } });
        else if (outcome.state === "queued") setResult({ tone: "waiting", text: `Queued on ${leg.name}: it pays as soon as liquidity is free.`, tx: { chain, hash: outcome.tx } });
        else if (outcome.state === "waiting") setResult({ tone: "waiting", text: `Waiting in line on ${leg.name}: it is paid the moment liquidity frees up there. Your shares keep earning meanwhile.`, tx: { chain, hash: tx } });
        else if (outcome.state === "cancelled") setResult({ tone: "waiting", text: `Not paid: the fee on ${leg.name} rose above the one you saw. Your shares are back.` });
        else setResult({ tone: "waiting", text: `Not approved. ${outcome.reason} Your shares are unchanged.` });
      }
      void refreshRoute();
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
        <h1 id="pool-title">Pool</h1>
        <p className={w.lead}>
          Transfers are paid from this pool. Liquidity providers deposit USDC on either chain and earn the fee on every transfer. Shares are kept
          by the hub, the one contract that sees both chains.
        </p>
      </section>

      <section className={track.field} style={{ "--span": span } as React.CSSProperties} aria-labelledby="liquidity-title">
        <h2 id="liquidity-title" className="visually-hidden">
          Liquidity on each chain
        </h2>
        <Ruler span={span} step={span / 5} unit="USDC" />
        <ol className={track.lanes} data-last="true">
          {(["base", "uni"] as const).map((key, i) => {
            const held = pool ? Number(pool[key]) / 1e6 : 0;
            return (
              <Lane
                key={key}
                number={i + 1}
                name={LEGS[key].name}
                detail={
                  <span>
                    {free[key] !== undefined ? `${formatUsdcCents(free[key]!)} USDC free. ` : ""}
                    {feeInto[key] !== undefined ? `Fee in: ${bpsPercent(feeInto[key]!)}` : "Reading"}
                  </span>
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

      <section className={`sheet ${w.work}`}>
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
                <input inputMode="decimal" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
                <span>USDC</span>
              </span>
            </label>
            {mode === "withdraw" && position && position.value > 0n ? (
              <button type="button" className={w.secondary} style={{ width: "fit-content" }} onClick={() => setText(formatUsdc(position.value).replace(/,/g, ""))} disabled={busy}>
                Withdraw all, {formatUsdcCents(position.value)} USDC
              </button>
            ) : null}
            <button type="submit" className={`${w.primary} ${w.ink}`} disabled={busy || amount === undefined || state?.status === "closed"}>
              {label}
            </button>
            {mode === "deposit" ? (
              <p className={w.note}>
                Two transactions the first time on each chain: an approval, then the deposit. Your shares are minted once the chain confirms
                it, about a minute later.
              </p>
            ) : (
              <p className={w.note}>
                Fee {feeInto[chain] !== undefined ? bpsPercent(feeInto[chain]!) : "–"}, the same a transfer into {LEGS[chain].name} pays now; it stays
                in the pool. If {LEGS[chain].name} is short, your withdrawal waits in line and is paid the moment liquidity frees up.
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
              <p className={result.tone === "done" ? w.note : w.wait} role="status" style={result.tone === "done" ? { color: "var(--ink)", fontWeight: 700, fontSize: "var(--step-0)" } : undefined}>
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
                  <button type="button" className={w.secondary} onClick={() => void connect()}>
                    Connect a wallet
                  </button>
                  <small>to see your share</small>
                </>
              )}
            </dd>
            <dt>Pool</dt>
            <dd>
              {pool ? `${formatUsdcCents(pool.totalAssets)} USDC` : "–"}
              <small>Across both chains, including escrow on its way back to the pool.</small>
            </dd>
            <dt>You earn</dt>
            <dd>
              The fee on every transfer and every rescue, and on other LPs' withdrawals, in proportion to your share.
              <small>5 bps while the pool is balanced. Up to 40 bps into a chain that is running low, as little as 1 bp out of a chain holding more than its share.</small>
            </dd>
            <dt>Risk</dt>
            <dd>
              Testnet only, unaudited.
              <small>
                Transfers are paid before the origin chain is final, up to a limit. If a deposit were reorganized away after a payout, the loss is
                shared by every share, and instant payouts from that chain stop until the operator resumes them.
              </small>
            </dd>
          </dl>
        </div>
      </section>
    </>
  );
}
