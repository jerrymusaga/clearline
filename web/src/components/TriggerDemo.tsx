"use client";

import { useEffect, useRef, useState } from "react";
import { encodeAbiParameters, getAddress, isAddress, parseAbi, parseEventLogs, parseUnits, toEventSelector, type Address, type Hex } from "viem";
import { chainlinkAbi, erc20Abi, hubStandingAbi, standingAbi } from "@/lib/abi";
import { clients, lasnaClient } from "@/lib/clients";
import { HUB, LEGS, txUrl } from "@/lib/config";
import { formatUsdc, shortHash } from "@/lib/format";
import { conditions, rescue } from "@/lib/recorded";
import { rejected, switchTo, useWallet, walletClient } from "@/lib/wallet";
import { ConnectButton } from "./ConnectButton";
import { External } from "./Icons";
import { Ruler } from "./track/Ruler";
import styles from "./TwoChains.module.css";
import track from "./track/track.module.css";
import w from "./work.module.css";
import t from "./TriggerDemo.module.css";

const feedAbi = parseAbi([
  "event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)",
]);
const triggerAbi = parseAbi(["event Decided(bytes32 indexed standingId, bool pay, uint256 observed)"]);
const releasedAbi = parseAbi(["event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)"]);
const deliveredEvent = parseAbi(["event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)"])[0];

const RULE = [
  { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
  { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" },
] as const;
const ANSWER_UPDATED = BigInt(toEventSelector("AnswerUpdated(int256,uint256,uint256)"));
const ANY = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn;
const SLT = 4;
const SGT = 5;
const LOCK_SECONDS = 3600;
/** Updates in the next two minutes of Base blocks are ignored: the escrow is confirmed by then, so
 *  the update that pays is never one the payment had to wait for. */
const IGNORE_BLOCKS = 600n;
const SPAN = 6;

type Order = { id: Hex; tx: Hex; amount: string; recipient: Address; line: string; above: boolean; lasnaFrom: string; fromBlock: string };
type Outcome = { update: Hex; price: bigint; decided?: Hex; paid: Hex; amount: bigint; blocks: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const key = (account: Address) => `clearline:trigger:price:${account.toLowerCase()}`;
function load(account: Address): Order | undefined {
  try {
    return (JSON.parse(localStorage.getItem(key(account)) ?? "null") as Order | null) ?? undefined;
  } catch {
    return undefined;
  }
}
function save(account: Address, o: Order | undefined) {
  try {
    if (o) localStorage.setItem(key(account), JSON.stringify(o));
    else localStorage.removeItem(key(account));
  } catch {}
}
const dollars = (v: bigint) => `$${(Number(v) / 1e8).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function sent(hash: Hex) {
  const receipt = await clients.uni.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
  return receipt;
}

/** Chainlink's ETH/USD on Base, read through its proxy every few seconds, and how many updates were seen. */
export function useChainlinkPrice(): { price?: bigint; updates: number } {
  const proxy = rescue?.feed; // answers reads from any contract; the aggregator answers only direct calls
  const [price, setPrice] = useState<bigint | undefined>();
  const [updates, setUpdates] = useState(0);
  useEffect(() => {
    if (!proxy) return;
    let stop = false;
    let last: bigint | undefined;
    void (async () => {
      while (!stop) {
        try {
          const [, v] = await clients.base.readContract({ address: proxy, abi: chainlinkAbi, functionName: "latestRoundData" });
          if (last !== undefined && v !== last) setUpdates((n) => n + 1);
          last = v;
          setPrice(v);
        } catch {}
        await sleep(4000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [proxy]);
  return { price, updates };
}

/**
 * Pay when a price crosses a line, with your own wallet: escrow on Unichain, paid to a recipient on
 * Base when a Chainlink ETH/USD update on Base crosses the line. Nobody here controls the price.
 */
export function TriggerDemo({ price, blocked }: { price?: bigint; blocked?: string }) {
  const wallet = useWallet();
  const account = wallet.status === "connected" ? wallet.address : undefined;
  const trigger = conditions?.eventTrigger;
  const feed = rescue?.aggregator; // emits AnswerUpdated
  const [order, setOrder] = useState<Order | undefined>();
  const [above, setAbove] = useState(true);
  const [lineText, setLineText] = useState("");
  const [payTo, setPayTo] = useState("");
  const [amountText, setAmountText] = useState("10");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [shown, setShown] = useState<Order | undefined>(); // the finished order, until "Try again"
  const [baseHead, setBaseHead] = useState<bigint | undefined>();

  useEffect(() => {
    if (!account) return;
    setOrder(load(account));
    setOutcome(null);
    setConfirmed(false);
  }, [account]);


  // A line a little past the price, once, so a real update is likely to cross it within minutes.
  useEffect(() => {
    if (price === undefined || lineText) return;
    setLineText((Number(price) / 1e8 + (above ? 1 : -1)).toFixed(2));
  }, [price, above, lineText]);

  // Once the escrow is open: confirmed after about a minute, then paid when an update crosses.
  useEffect(() => {
    const o = order;
    if (!o || !trigger || !feed || outcome) return;
    let stop = false;
    void (async () => {
      const lasnaFrom = BigInt(o.lasnaFrom);
      while (!stop) {
        try {
          const s = await lasnaClient.readContract({ address: HUB, abi: hubStandingAbi, functionName: "standing", args: [o.id] });
          if (s[6]) {
            setConfirmed(true);
            break;
          }
        } catch {}
        await sleep(2000);
      }
      while (!stop) {
        try {
          const released = (await lasnaClient.getLogs({ address: HUB, event: releasedAbi[0], args: { standingId: o.id }, fromBlock: lasnaFrom }))[0];
          if (released) {
            const head = await clients.base.getBlockNumber();
            const paid = (await clients.base.getLogs({ address: LEGS.base.spoke, event: deliveredEvent, args: { orderId: released.args.orderId }, fromBlock: head - 180n, toBlock: head }))[0];
            if (paid) {
              const decided = (await lasnaClient.getLogs({ address: trigger, event: triggerAbi[0], args: { standingId: o.id }, fromBlock: lasnaFrom }))[0];
              const observed = BigInt.asIntN(256, decided?.args.observed ?? 0n);
              const update = (
                await clients.base.getLogs({ address: feed, event: feedAbi[0], args: { current: observed }, fromBlock: paid.blockNumber! - 180n, toBlock: paid.blockNumber! })
              ).at(-1);
              setOutcome({
                update: update?.transactionHash ?? paid.transactionHash!,
                price: observed,
                decided: decided?.transactionHash ?? undefined,
                paid: paid.transactionHash!,
                amount: paid.args.amountOut!,
                blocks: update ? Number(paid.blockNumber! - update.blockNumber!) : 0,
              });
              setShown(o);
              if (account) save(account, undefined);
              return;
            }
          }
        } catch {}
        await sleep(400);
      }
    })();
    return () => {
      stop = true;
    };
  }, [order, outcome, trigger, feed, account]);

  // While the order waits: Base's head, to say whether the ignored first two minutes are over.
  useEffect(() => {
    if (!order || outcome) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        try {
          setBaseHead(await clients.base.getBlockNumber());
        } catch {}
        await sleep(2000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [order, outcome]);

  if (!trigger || !feed) return null;

  let amount: bigint | undefined;
  try {
    amount = parseUnits(amountText.trim() || "0", 6);
  } catch {
    amount = undefined;
  }
  let line: bigint | undefined;
  try {
    line = parseUnits(lineText.trim() || "0", 8);
  } catch {
    line = undefined;
  }
  const amountOk = amount !== undefined && amount >= 1_000_000n && amount <= 100_000_000n;
  const lineOk = line !== undefined && line > 0n;
  const recipient = isAddress(payTo.trim()) ? getAddress(payTo.trim()) : undefined;
  const toSelf = !!recipient && !!account && recipient.toLowerCase() === account.toLowerCase();

  const escrow = async () => {
    setError(null);
    setBusy("Approve in wallet");
    try {
      const uni = LEGS.uni;
      await switchTo(uni);
      const wc = await walletClient(uni);
      const allowed = await clients.uni.readContract({ address: uni.usdc, abi: erc20Abi, functionName: "allowance", args: [account!, uni.spoke] });
      if (allowed < amount!) {
        const h = await wc.writeContract({ account: account!, chain: uni.chain, address: uni.usdc, abi: erc20Abi, functionName: "approve", args: [uni.spoke, amount!] });
        setBusy("Approving");
        await sent(h);
      }
      const fromBlock = (await clients.base.getBlockNumber()) + IGNORE_BLOCKS;
      const rule = encodeAbiParameters(RULE, [BigInt(LEGS.base.chain.id), feed, ANSWER_UPDATED, ANY, 1, above ? SGT : SLT, BigInt.asUintN(256, line!), false, Number(fromBlock)]);
      const lasnaFrom = (await lasnaClient.getBlockNumber()) - 5n;
      setBusy("Escrow in wallet");
      const hash = await wc.writeContract({
        account: account!,
        chain: uni.chain,
        address: uni.spoke,
        abi: standingAbi,
        functionName: "openStanding",
        args: [BigInt(LEGS.base.chain.id), recipient!, amount!, trigger, rule, "0x", BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS)],
      });
      setBusy("Escrowing");
      const receipt = await sent(hash);
      const [o] = parseEventLogs({ abi: standingAbi, eventName: "StandingOpened", logs: receipt.logs });
      const next: Order = {
        id: o!.args.standingId,
        tx: hash,
        amount: amount!.toString(),
        recipient: recipient!,
        line: line!.toString(),
        above,
        lasnaFrom: lasnaFrom.toString(),
        fromBlock: fromBlock.toString(),
      };
      setOrder(next);
      setShown(undefined);
      setOutcome(null);
      setConfirmed(false);
      if (account) save(account, next);
    } catch (e) {
      setError(rejected(e) ? "You declined it in your wallet. Nothing was sent." : e instanceof Error ? e.message.split("\n")[0]! : String(e));
    } finally {
      setBusy(null);
    }
  };

  const connected = wallet.status === "connected";
  const view = shown ?? order;
  const shownAmount = view ? formatUsdc(BigInt(view.amount)) : amountOk ? formatUsdc(amount!) : "the";
  const shownLine = view ? dollars(BigInt(view.line)) : lineOk ? dollars(line!) : "your line";
  const shownAbove = view ? view.above : above;
  const payee = view?.recipient ?? recipient;
  const who = payee ? shortHash(payee) : "the address you give";
  const step = !view ? 1 : outcome ? 3 : 2;

  return (
    <div className={t.demo}>
      <ol className={t.steps}>
        <li data-done={step > 1} data-current={step === 1}>
          <h4>The line, and the rule</h4>
          <p>The rule goes into the order you sign. EventTrigger, a contract on Reactive Network, keeps it and reads every Chainlink update.</p>
          <dl className={`${w.facts} ${t.rule}`}>
            <dt>
              When ETH/USD goes {shownAbove ? "above" : "below"} {shownLine}
            </dt>
            <dd>
              {shownAmount} USDC paid to {who} on Base Sepolia
              <small>less the route fee</small>
            </dd>
            <dt>Until then</dt>
            <dd>
              Held in the Unichain vault. Locked for an hour; after that you can cancel and take it back
              <small>Updates in the first two minutes are ignored, while the escrow is confirmed</small>
            </dd>
          </dl>
          {!view ? (
            <div className={t.form}>
              <div className={t.row}>
                <div className={w.field}>
                  <span className={w.label}>When ETH/USD goes</span>
                  <div className={w.segmented} role="group" aria-label="Above or below">
                    {[true, false].map((a) => (
                      <button
                        key={String(a)}
                        type="button"
                        aria-pressed={above === a}
                        onClick={() => {
                          setAbove(a);
                          if (price !== undefined) setLineText((Number(price) / 1e8 + (a ? 1 : -1)).toFixed(2));
                        }}
                        disabled={!!busy}
                      >
                        {a ? "Above" : "Below"}
                      </button>
                    ))}
                  </div>
                </div>
                <label className={w.field}>
                  <span className={w.label}>The line</span>
                  <span className={w.input}>
                    <span>$</span>
                    <input inputMode="decimal" autoComplete="off" spellCheck={false} value={lineText} onChange={(e) => setLineText(e.target.value)} disabled={!!busy} />
                  </span>
                </label>
              </div>
              <label className={`${w.field} ${t.address}`}>
                <span className={w.label}>Pay to, on Base Sepolia</span>
                <span className={w.input}>
                  <input autoComplete="off" spellCheck={false} placeholder="0x…" value={payTo} onChange={(e) => setPayTo(e.target.value)} disabled={!!busy} />
                </span>
              </label>
              <div className={t.row}>
                <label className={w.field}>
                  <span className={w.label}>Amount</span>
                  <span className={w.input}>
                    <input inputMode="decimal" autoComplete="off" spellCheck={false} value={amountText} onChange={(e) => setAmountText(e.target.value)} disabled={!!busy} />
                    <span>USDC</span>
                  </span>
                </label>
                {connected ? (
                  <button type="button" className={`${w.primary} ${w.ink}`} onClick={() => void escrow()} disabled={!!busy || !!blocked || !amountOk || !lineOk || !recipient || toSelf}>
                    {busy ?? "Escrow"}
                  </button>
                ) : (
                  <ConnectButton className={`${w.primary} ${w.ink}`} />
                )}
              </div>
              {toSelf ? <p className={w.wait}>That is your own wallet. Give the address of whoever should be paid.</p> : null}
              {blocked ? <p className={w.wait}>{blocked}</p> : null}
            </div>
          ) : (
            <p className={t.done}>
              {shownAmount} USDC{" "}
              <a href={txUrl("uni", view.tx)} target="_blank" rel="noreferrer">
                escrowed on Unichain <External size={14} />
              </a>
            </p>
          )}
        </li>
        <li data-done={!!outcome} data-current={step === 2}>
          <h4>Chainlink decides</h4>
          <p>Nobody sends anything now. When an update crosses the line, EventTrigger sees it on Reactive Network and pays.</p>
          {step === 2 ? (
            <p className={confirmed && !blocked ? t.live : w.wait} role="status">
              {blocked
                ? blocked
                : !confirmed
                  ? "Unichain is confirming the escrow, about a minute."
                  : baseHead !== undefined && view && baseHead < BigInt(view.fromBlock)
                    ? `Escrow confirmed. Updates in the next ${Math.ceil(Number(BigInt(view.fromBlock) - baseHead) / 5)} s are ignored, so the payment never waits on the confirmation.`
                    : `The next Chainlink update ${shownAbove ? "above" : "below"} ${shownLine} pays. The last was ${price !== undefined ? dollars(price) : "…"}.`}
            </p>
          ) : null}
        </li>
      </ol>
      {error ? (
        <p className={w.problem} role="alert">
          {error}
        </p>
      ) : null}
      {outcome && view ? <Race outcome={outcome} above={view.above} line={BigInt(view.line)} /> : null}
      {outcome ? (
        <button
          type="button"
          className={`${w.secondary} ${t.again}`}
          onClick={() => {
            setShown(undefined);
            setOutcome(null);
            setConfirmed(false);
            setOrder(undefined);
            setLineText("");
          }}
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** The payout, replayed at real speed from its blocks: the Chainlink update at 0, the payment at the measured time. */
function Race({ outcome, above, line }: { outcome: Outcome; above: boolean; line: bigint }) {
  const seconds = Math.round(outcome.blocks * 2) / 10;
  const field = useRef<HTMLDivElement>(null);
  const [landed, setLanded] = useState(false);

  useEffect(() => {
    const el = field.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.style.setProperty("--t", String(seconds));
      setLanded(true);
      return;
    }
    setLanded(false);
    el.style.setProperty("--t", "0");
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now + 300;
      const v = Math.max(0, Math.min(seconds, (now - start) / 1000));
      el.style.setProperty("--t", String(v));
      if (v < seconds) frame = requestAnimationFrame(tick);
      else setLanded(true);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [seconds]);

  return (
    <div className={`${w.strip} ${t.strip}`}>
      <ul className={`${track.links} ${t.links}`}>
        <li>
          <a href={txUrl("base", outcome.update)} target="_blank" rel="noreferrer">
            Chainlink update to {dollars(outcome.price)} <External size={14} />
          </a>
        </li>
        {outcome.decided ? (
          <li>
            <a href={txUrl("lasna", outcome.decided)} target="_blank" rel="noreferrer">
              EventTrigger decides <External size={14} />
            </a>
          </li>
        ) : null}
        <li>
          <a href={txUrl("base", outcome.paid)} target="_blank" rel="noreferrer">
            Paid on Base <External size={14} />
          </a>
        </li>
      </ul>
      <div className={track.field} ref={field} style={{ "--span": SPAN } as React.CSSProperties}>
        <Ruler span={SPAN} step={1} />
        <ol className={track.lanes} data-last="true">
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">1</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Base Sepolia</span>
              <span>Chainlink, and the recipient.</span>
            </div>
            <div className={track.course}>
              <span className={styles.tick} data-label={above ? "Above" : "Below"} data-place="below" style={{ "--at": 0 } as React.CSSProperties} />
              <div className={track.run} data-landed={landed} style={{ "--until": seconds } as React.CSSProperties}>
                <span className={track.bar} />
                <span className={track.finish} />
                <span className={`${track.mark} ${t.mark}`}>
                  <b>{seconds.toFixed(1)}&nbsp;s</b>
                  <span>paid {formatUsdc(outcome.amount)} USDC</span>
                </span>
              </div>
            </div>
          </li>
          <li className={`${track.row} ${track.lane} ${styles.infield}`}>
            <span className={`${track.plate} ${styles.ghost}`} aria-hidden="true">RN</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Reactive</span>
              <span>
                EventTrigger tests {dollars(outcome.price)} against {dollars(line)} and pays.
              </span>
            </div>
            <div className={track.course} />
          </li>
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">2</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Unichain Sepolia</span>
              <span>The escrow it came from.</span>
            </div>
            <div className={track.course} />
          </li>
        </ol>
      </div>
    </div>
  );
}
