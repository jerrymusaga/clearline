"use client";

import { useEffect, useState } from "react";
import { formatEther } from "viem";
import { LEGS, USDC_FAUCET } from "@/lib/config";
import { describeTransfer, transferLinks } from "@/lib/describe";
import { bpsPercent, formatUsdc, shortHash } from "@/lib/format";
import { dismissError } from "@/lib/session";
import { loadTransfers, type Transfer } from "@/lib/transfer";
import { useBalances } from "@/lib/useBalances";
import { useSendForm } from "@/lib/useSendForm";
import { connect, useWallet } from "@/lib/wallet";
import { Alert, External, Swap } from "../Icons";
import { MyRun } from "../SendRow";
import { Lane } from "../track/Lane";
import { Ruler } from "../track/Ruler";
import track from "../track/track.module.css";
import w from "../work.module.css";

export function SendScreen() {
  const form = useSendForm();
  const wallet = useWallet();
  const { session, route, quote } = form;
  const state = route.state;
  const dir = state?.directions[form.from === "base" ? "base->uni" : "uni->base"];
  const balances = useBalances(wallet.address, form.from, session.transfer?.paid?.tx ?? session.phase);
  const [history, setHistory] = useState<Transfer[]>([]);
  const [now, setNow] = useState(0);

  useEffect(() => {
    setHistory(loadTransfers());
    setNow(Math.floor(Date.now() / 1000));
  }, [session.transfer]);

  const from = LEGS[form.from];
  const to = LEGS[form.to];
  const short = balances.usdc !== undefined && form.amount !== undefined && balances.usdc < form.amount;
  const noGas = balances.gas === 0n;

  let arrives = "";
  if (quote && dir && state) {
    if (quote.queues) arrives = `Queues: ${to.name} holds ${formatUsdc(dir.freeLiquidity)} USDC free right now.`;
    else if (quote.mode === "held") arrives = `After about ${state.finalityDelay} s held for finality.`;
    else arrives = "In about 2 seconds.";
  }

  return (
    <>
      <section className={`wrap ${w.band}`} aria-labelledby="send-title">
        <h1 id="send-title">Send USDC</h1>
        <p className={w.lead}>
          Paid on the other chain about two seconds after your deposit lands. One signature, with gas on the chain you send from.
        </p>
        {state && state.status !== "open" ? <p className={w.lead}>{state.reason}</p> : null}
      </section>

      {session.transfer ? (
        <section className={`${track.field} ${w.strip}`} style={{ "--span": 20 } as React.CSSProperties} aria-label="Your transfer">
          <Ruler span={20} step={2} />
          <ol className={track.lanes} data-last="true">
            <Lane number={1} name="Your transfer" detail={<span>{`${LEGS[session.transfer.from].name} to ${LEGS[session.transfer.to].name}`}</span>}>
              <MyRun session={session} />
            </Lane>
          </ol>
        </section>
      ) : null}

      <section className={`sheet ${w.work}`}>
        <div className={`wrap ${w.split}`}>
          <form
            className={w.fields}
            onSubmit={(event) => {
              event.preventDefault();
              form.submit();
            }}
          >
            <label className={w.field}>
              <span className={w.label}>Amount</span>
              <span className={w.input}>
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={form.text}
                  onChange={(event) => form.setText(event.target.value)}
                  disabled={form.busy}
                />
                <span>USDC</span>
              </span>
            </label>
            <div className={w.pair}>
              <div className={w.field}>
                <span className={w.label}>From</span>
                <span className={w.chain}>{from.name}</span>
              </div>
              <button type="button" className={w.swap} onClick={form.flip} disabled={form.busy} title="Swap the direction">
                <Swap />
                <span className="visually-hidden">Swap the direction</span>
              </button>
              <div className={w.field}>
                <span className={w.label}>To</span>
                <span className={w.chain}>{to.name}</span>
              </div>
            </div>
            <button type="submit" className={w.primary} disabled={!form.canSend}>
              {form.button}
            </button>
            {wallet.status !== "connected" ? (
              <div className={w.connectRow}>
                {(wallet.options.length > 1 ? wallet.options : [undefined]).map((option) => (
                  <button
                    key={option?.id ?? "any"}
                    type="button"
                    className={w.secondary}
                    onClick={() => void connect(option?.id)}
                    disabled={wallet.status === "connecting"}
                  >
                    {wallet.status === "connecting" ? "Connecting" : option ? `Connect ${option.name}` : "Connect a wallet"}
                  </button>
                ))}
                <small>{wallet.error ?? "Send works once a wallet is connected."}</small>
              </div>
            ) : null}
            {session.error ? (
              <p className={w.problem} role="alert">
                <Alert />
                <span>
                  {session.error.message}{" "}
                  {session.error.recovery ? (
                    <a href={session.error.recovery.href} target="_blank" rel="noreferrer">
                      {session.error.recovery.label}
                    </a>
                  ) : null}
                </span>
                <button type="button" onClick={dismissError}>
                  Dismiss
                </button>
              </p>
            ) : null}
            {quote?.blocked || (!quote && form.amount === undefined) ? <p className={w.note}>{form.outcome}</p> : null}
          </form>

          <dl className={w.facts} aria-live="polite">
            <dt>You receive</dt>
            <dd>
              <span className={w.big}>{quote && !quote.blocked ? `${formatUsdc(quote.amountOut)} USDC` : "–"}</span>
              <small>
                on {to.name}, to the address you send from
                {dir ? `, after a ${bpsPercent(dir.feeBps)} fee` : ""}
              </small>
            </dd>
            <dt>Arrives</dt>
            <dd>{arrives || "–"}</dd>
            <dt>Your wallet</dt>
            <dd>
              {wallet.status === "connected" && wallet.address ? (
                <>
                  <span className="code">{shortHash(wallet.address)}</span>
                  <small>
                    {balances.usdc !== undefined ? `${formatUsdc(balances.usdc)} USDC` : "Reading balances"}
                    {balances.gas !== undefined ? ` and ${Number(formatEther(balances.gas)).toFixed(4)} ETH on ${from.name}` : ""}
                  </small>
                  {short ? (
                    <small>
                      Not enough USDC: <a href={USDC_FAUCET}>get test USDC from Circle&rsquo;s faucet</a>.
                    </small>
                  ) : null}
                  {noGas ? (
                    <small>
                      No ETH for gas: <a href={from.gasFaucet}>get test ETH for {from.name}</a>.
                    </small>
                  ) : null}
                </>
              ) : (
                <>
                  Not connected
                  <small>Connect a wallet to send.</small>
                </>
              )}
            </dd>
          </dl>
        </div>
        <div className="wrap">
          <details className={w.details}>
            <summary>Details</summary>
            <dl className={w.facts}>
              <dt>Fee</dt>
              <dd>
                {dir ? `${bpsPercent(dir.feeBps)} (${dir.feeBps} bps)` : "–"}
                <small>Set by the pool: dearer into a chain that is running low, cheaper out of it.</small>
              </dd>
              <dt>Instant limit</dt>
              <dd>
                {dir ? `${formatUsdc(dir.instantBudget < dir.freeLiquidity ? dir.instantBudget : dir.freeLiquidity)} USDC` : "–"}
                <small>
                  Above it, the hub waits about {state?.finalityDelay ?? 60} s and checks your deposit is still on {from.name} before paying.
                </small>
              </dd>
              <dt>If not paid</dt>
              <dd>
                Refunded in full on {from.name} after 10 minutes.
                <small>Nothing to claim: the refund is sent to you.</small>
              </dd>
            </dl>
          </details>
        </div>
      </section>

      {history.length === 0 ? null : (
        <section className={`sheet ${w.work}`} aria-labelledby="history-title">
          <div className="wrap">
            <h2 id="history-title">Your transfers</h2>
            <p className={w.note}>Kept in this browser.</p>
            <div className={w.scroll} style={{ marginTop: "1rem" }}>
              <table className={w.table}>
                <thead>
                  <tr>
                    <th scope="col">State</th>
                    <th scope="col">From</th>
                    <th scope="col">To</th>
                    <th scope="col">Sent</th>
                    <th scope="col">Received</th>
                    <th scope="col">Transactions</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((t) => (
                    <tr key={t.orderId}>
                      <td>
                        <strong>{describeTransfer(t, now).headline}</strong>
                      </td>
                      <td>{LEGS[t.from].name}</td>
                      <td>{LEGS[t.to].name}</td>
                      <td>{formatUsdc(t.order.amount)}</td>
                      <td>{t.paid ? formatUsdc(t.order.amountOut) : "–"}</td>
                      <td>
                        <ul className={track.links}>
                          {transferLinks(t).map((link) => (
                            <li key={link.label}>
                              <a href={link.href} target="_blank" rel="noreferrer">
                                {link.label} <External size={14} />
                              </a>
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
