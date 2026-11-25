"use client";

import { useEffect, useState } from "react";
import { systemAbi } from "@/lib/abi";
import { lasnaClient } from "@/lib/clients";
import { SYSTEM, addressUrl, txUrl } from "@/lib/config";
import { conditions, rescue } from "@/lib/recorded";
import { External } from "../Icons";
import { TriggerDemo, useChainlinkPrice } from "../TriggerDemo";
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

/** Pay someone on Base when Chainlink's ETH/USD price on Base crosses a line: an escrow on Unichain, released by EventTrigger. */
export function WhenScreen() {
  const { price, updates } = useChainlinkPrice();
  const funds = useTriggerFunds();
  const blocked = funds === "closed" ? "EventTrigger is out of funds, so it hears no updates until it is funded again. Nothing can be paid now." : undefined;
  const last = conditions?.triggerRuns.filter((r) => r.mode === "price" && r.baseBlocks !== null).at(-1);
  return (
    <>
      <section className={`wrap ${w.band}`} aria-labelledby="when-title">
        <div className={s.head}>
          <div>
            <h1 id="when-title">Pay when something happens.</h1>
            <p className={w.lead}>
              USDC held on Unichain Sepolia, paid to anyone on Base Sepolia about a second after the event you choose. Here the event is Chainlink&rsquo;s
              ETH/USD price crossing your line, which nobody here controls. You set a rule; nobody writes a contract or watches the price.
            </p>
          </div>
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
        </div>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="trigger-title">
        <div className="wrap">
          <h2 id="trigger-title">Your payment</h2>
          <TriggerDemo price={price} blocked={blocked} />
        </div>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="how-title">
        <div className="wrap">
          <h2 id="how-title">What happens</h2>
          <p className={w.laneNote}>
            Your USDC waits in Clearline&rsquo;s vault on Unichain. EventTrigger, a contract on Reactive Network, holds your rule and reads every
            Chainlink update on Base. The first update past your line releases the payment, and Clearline&rsquo;s pool on Base pays the recipient in
            that same Reactive transaction. The price is one example: the same rule works on any contract&rsquo;s event, such as a market&rsquo;s
            result or a delivery, and <a href="/build">Build</a> shows how.
          </p>
        </div>
      </section>
    </>
  );
}
