"use client";

import { useEffect, useState } from "react";
import { systemAbi } from "@/lib/abi";
import { lasnaClient } from "@/lib/clients";
import { LEGS, SYSTEM, addressUrl, txUrl } from "@/lib/config";
import { conditions, rescue } from "@/lib/recorded";
import { External } from "../Icons";
import { PaidDemo } from "../PaidDemo";
import { TriggerDemo, useChainlinkPrice } from "../TriggerDemo";
import { UniswapDemo, dollars as usd, useUniswapPrice } from "../UniswapDemo";
import w from "../work.module.css";
import s from "./RescueScreen.module.css";

type Funds = "open" | "low" | "closed";
const FUNDS_TEXT: Record<Funds, string> = { open: "listening", low: "listening, funds low", closed: "out of funds" };

/** Whether EventTrigger can act: a reactive contract in debt hears nothing until it is funded again. */
function useTriggerFunds(): Funds | undefined {
  const trigger = conditions?.eventTrigger;
  const [funds, setFunds] = useState<Funds>();
  useEffect(() => {
    if (!trigger) return;
    let stop = false;
    const read = async () => {
      try {
        const [debt, reserves, balance] = await Promise.all([
          lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "debt", args: [trigger] }),
          lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "reserves", args: [trigger] }),
          lasnaClient.getBalance({ address: trigger }),
        ]);
        if (!stop) setFunds(debt > 0n ? "closed" : reserves + balance < 500_000_000_000_000_000n ? "low" : "open");
      } catch {}
    };
    void read();
    const id = setInterval(read, 15_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [trigger]);
  return funds;
}

const dollars = (v: bigint) => `$${(Number(v) / 1e8).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type When = "price" | "uniswap" | "paid";
const WHENS: { key: When; label: string }[] = [
  { key: "price", label: "A price crosses a line" },
  { key: "uniswap", label: "ETH on Uniswap" },
  { key: "paid", label: "Someone is paid" },
];

/** Which rule the page shows: the price by default, "#uniswap" or "#paid" for the others. */
function useWhen(): [When, (w: When) => void] {
  const [when, setWhen] = useState<When>("price");
  useEffect(() => {
    if (window.location.hash === "#paid") setWhen("paid");
    if (window.location.hash === "#uniswap") setWhen("uniswap");
  }, []);
  const choose = (w: When) => {
    setWhen(w);
    try {
      window.history.replaceState(null, "", w === "price" ? window.location.pathname : `#${w}`);
    } catch {}
  };
  return [when, choose];
}

/**
 * Pay someone on Base when something happens: Chainlink's ETH/USD crossing a line, or you being paid on
 * Base. Either way, USDC escrowed on Unichain and released by EventTrigger.
 */
export function WhenScreen() {
  const { price, updates } = useChainlinkPrice();
  const poolPrice = useUniswapPrice();
  const pool = conditions?.uniswap;
  const uniRun = conditions?.uniswapRun;
  const funds = useTriggerFunds();
  const [when, setWhen] = useWhen();
  const blocked = funds === "closed" ? "EventTrigger is out of funds, so it hears no events until it is funded again. Nothing can be paid now." : undefined;
  const last = conditions?.triggerRuns.filter((r) => r.mode === "price" && r.baseBlocks !== null).at(-1);
  const chain = conditions?.reach?.chain;
  return (
    <>
      <section className={`wrap ${w.band}`} aria-labelledby="when-title">
        <div className={s.head}>
          <div>
            <h1 id="when-title">Pay when something happens.</h1>
            <p className={w.lead}>
              USDC held in Clearline&rsquo;s vault, paid to anyone about a second after the event you choose: a price crossing your line, or a payment
              reaching someone. You set a rule; nobody writes a contract or watches for the event.
            </p>
          </div>
          {when === "uniswap" ? (
            <div className={s.ours} aria-live="polite">
              <div className={s.oursHead}>
                <span className="track-voice">ETH on Uniswap, live</span>
              </div>
              <p className={s.health}>
                <span>{poolPrice !== undefined ? usd(poolPrice) : "–"}</span>
              </p>
              <dl className={s.oursFacts}>
                <dt>From</dt>
                <dd>
                  Our native ETH/USDC pool on Uniswap v4, Base Sepolia
                  {pool ? (
                    <a href={addressUrl("base", pool.poolManager)} target="_blank" rel="noreferrer">
                      PoolManager <External size={14} />
                    </a>
                  ) : null}
                </dd>
                <dt>On arrival</dt>
                <dd>
                  Swapped to ETH on the same pool
                  {pool ? (
                    <a href={addressUrl("base", pool.swapOnArrival)} target="_blank" rel="noreferrer">
                      SwapOnArrival <External size={14} />
                    </a>
                  ) : null}
                </dd>
                <dt>EventTrigger</dt>
                <dd>
                  <span className={s.lamp} data-status={funds ?? "low"} aria-hidden="true" />
                  {funds ? FUNDS_TEXT[funds] : "checking"}
                </dd>
                {uniRun ? (
                  <>
                    <dt>Last run</dt>
                    <dd>
                      Paid <span className={s.timeTrack}>{(uniRun.baseBlocks * 0.2).toFixed(1)} s</span> after the trade, as{" "}
                      {(Number(uniRun.ethOut) / 1e18).toFixed(4)} ETH
                      <a href={txUrl("base", uniRun.paid)} target="_blank" rel="noreferrer">
                        Paid <External size={14} />
                      </a>
                    </dd>
                  </>
                ) : null}
              </dl>
            </div>
          ) : when === "paid" ? (
            <div className={s.ours}>
              <div className={s.oursHead}>
                <span className="track-voice">When someone is paid</span>
              </div>
              <p className={s.health}>
                <span>{chain ? `${chain.second.seconds} s` : "–"}</span>
              </p>
              <dl className={s.oursFacts}>
                <dt>Watches</dt>
                <dd>
                  Clearline payments to the address you choose, on Base or Unichain
                  <a href={addressUrl("base", LEGS.base.spoke)} target="_blank" rel="noreferrer">
                    Base vault <External size={14} />
                  </a>
                  <a href={addressUrl("uni", LEGS.uni.spoke)} target="_blank" rel="noreferrer">
                    Unichain vault <External size={14} />
                  </a>
                </dd>
                <dt>EventTrigger</dt>
                <dd>
                  <span className={s.lamp} data-status={funds ?? "low"} aria-hidden="true" />
                  {funds ? FUNDS_TEXT[funds] : "checking"}
                </dd>
                {chain ? (
                  <>
                    <dt>Last run</dt>
                    <dd>
                      Paid <span className={s.timeTrack}>{chain.second.seconds} s</span> after the payment that set it off
                      <a href={txUrl(chain.second.paid.chain, chain.second.paid.tx)} target="_blank" rel="noreferrer">
                        Paid <External size={14} />
                      </a>
                    </dd>
                  </>
                ) : null}
              </dl>
            </div>
          ) : (
          <div className={s.ours} aria-live="polite">
            <div className={s.oursHead}>
              <span className="track-voice">ETH/USD, live</span>
            </div>
            <p className={s.health}>
              <span>{price !== undefined ? dollars(price) : "–"}</span>
            </p>
            <dl className={s.oursFacts}>
              <dt>From</dt>
              <dd>
                Chainlink on Base Sepolia
                {rescue?.aggregator ? (
                  <a href={addressUrl("base", rescue.aggregator)} target="_blank" rel="noreferrer">
                    Feed <External size={14} />
                  </a>
                ) : null}
              </dd>
              <dt>Updates</dt>
              <dd>{updates > 0 ? `${updates} since you opened this page` : "every few minutes"}</dd>
              <dt>EventTrigger</dt>
              <dd>
                <span className={s.lamp} data-status={funds ?? "low"} aria-hidden="true" />
                {funds ? FUNDS_TEXT[funds] : "checking"}
              </dd>
              {last ? (
                <>
                  <dt>Last paid</dt>
                  <dd>
                    <span className={s.timeTrack}>{((last.baseBlocks ?? 0) * 0.2).toFixed(1)} s</span> after the update
                    <a href={txUrl("base", last.outcomeTx)} target="_blank" rel="noreferrer">
                      Paid <External size={14} />
                    </a>
                  </dd>
                </>
              ) : null}
            </dl>
          </div>
          )}
        </div>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="trigger-title">
        <div className="wrap">
          <h2 id="trigger-title">Your payment</h2>
          <div className={`${w.field} ${s.whenPick}`}>
            <span className={w.label}>Pay when</span>
            <div className={w.segmented} role="group" aria-label="Pay when">
              {WHENS.map((o) => (
                <button key={o.key} type="button" aria-pressed={when === o.key} onClick={() => setWhen(o.key)}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          {when === "paid" ? <PaidDemo blocked={blocked} /> : when === "uniswap" ? <UniswapDemo price={poolPrice} blocked={blocked} /> : <TriggerDemo price={price} blocked={blocked} />}
        </div>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="how-title">
        <div className="wrap">
          <h2 id="how-title">What happens</h2>
          {when === "uniswap" ? (
            <p className={w.laneNote}>
              Your USDC waits in Clearline&rsquo;s vault on Unichain. EventTrigger, a contract on Reactive Network, reads every trade on the Uniswap
              v4 pool on Base: each one emits the pool&rsquo;s new price. The first trade that takes ETH under your line releases your money, and
              Clearline&rsquo;s pool on Base pays it in that same Reactive transaction. With &ldquo;arrive as ETH&rdquo;, it is paid to SwapOnArrival,
              which swaps it on the same pool and sends you the ETH, all in the payment&rsquo;s transaction. Uniswap decides when, and Uniswap is what it
              arrives through; Clearline and Reactive are everything between.
            </p>
          ) : when === "paid" ? (
            <p className={w.laneNote}>
              Your USDC waits in Clearline&rsquo;s vault on one chain. EventTrigger, a contract on Reactive Network, holds your rule: &ldquo;Clearline pays
              this address on this chain&rdquo;. When such a payment lands, from anyone, it releases your money, and Clearline&rsquo;s pool pays your
              recipient in that same Reactive transaction. One payment arriving sets off the next, with nobody in between. It hears payments made through
              Clearline, not plain token transfers. The same rule works on any contract&rsquo;s event, and <a href="/build">Build</a> shows how.
            </p>
          ) : (
          <p className={w.laneNote}>
            Your USDC waits in Clearline&rsquo;s vault on Unichain. EventTrigger, a contract on Reactive Network, holds your rule and reads every
            Chainlink update on Base. The first update past your line releases the payment, and Clearline&rsquo;s pool on Base pays the recipient in
            that same Reactive transaction. The price is one example: the same rule works on any contract&rsquo;s event, such as a market&rsquo;s
            result or a delivery, and <a href="/build">Build</a> shows how.
          </p>
          )}
        </div>
      </section>
    </>
  );
}
