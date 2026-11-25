"use client";

import { useEffect, useRef, useState } from "react";
import { encodeAbiParameters, parseAbi, parseEventLogs, parseUnits, toEventSelector, type Address, type Hex } from "viem";
import { erc20Abi, hubStandingAbi, standingAbi } from "@/lib/abi";
import { clients, lasnaClient } from "@/lib/clients";
import { HUB, LEGS, txUrl, type LegKey } from "@/lib/config";
import { formatUsdc, shortHash } from "@/lib/format";
import { conditions } from "@/lib/recorded";
import { rejected, switchTo, useWallet, walletClient } from "@/lib/wallet";
import { ConnectButton } from "./ConnectButton";
import { External } from "./Icons";
import { Ruler } from "./track/Ruler";
import styles from "./TwoChains.module.css";
import track from "./track/track.module.css";
import w from "./work.module.css";
import t from "./TriggerDemo.module.css";

const marketAbi = parseAbi([
  "function create(string question) returns (uint256)",
  "function resolve(uint256 marketId, uint256 outcome)",
  "event Created(uint256 indexed marketId, address indexed creator, string question)",
]);
const triggerAbi = parseAbi(["event Decided(bytes32 indexed standingId, bool pay, uint256 observed)"]);
const releasedAbi = parseAbi(["event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)"]);
const refundedAbi = parseAbi(["event StandingRefunded(bytes32 indexed standingId, address indexed owner, uint256 amount, uint256 total)"]);
const deliveredEvent = parseAbi(["event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)"])[0];

const RULE = [
  { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
  { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" },
] as const;
const RESOLVED = BigInt(toEventSelector("Resolved(uint256,uint256)"));
const EQ = 0;
const YES = 1n;
const NO = 2n;
const LOCK_SECONDS = 3600;
const SPAN = 6;

type Market = { id: string; tx: Hex; block: string };
type Order = { id: Hex; tx: Hex; amount: string; lasnaFrom: string };
type Outcome = {
  pay: boolean;
  resolveTx: Hex;
  decided?: Hex;
  outcomeTx?: Hex;
  amount?: bigint;
  /** Base blocks from the result to the payout, when both are on Base. */
  blocks?: number;
  seconds?: number;
};
type Saved = { market?: Market; order?: Order };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const key = (account: Address) => `clearline:trigger:${account.toLowerCase()}`;
function load(account: Address): Saved {
  try {
    return JSON.parse(localStorage.getItem(key(account)) ?? "{}") as Saved;
  } catch {
    return {};
  }
}
function save(account: Address, s: Saved) {
  try {
    localStorage.setItem(key(account), JSON.stringify(s));
  } catch {}
}

async function sent(chain: LegKey, hash: Hex) {
  const receipt = await clients[chain].waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
  return receipt;
}

/** Polls `probe` until it returns something, every `ms`, for up to `limit` ms. */
async function until<T>(probe: () => Promise<T | undefined>, ms: number, limit: number): Promise<T | undefined> {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    try {
      const v = await probe();
      if (v !== undefined) return v;
    } catch {} // public RPCs drop a request now and then
    await sleep(ms);
  }
  return undefined;
}

/**
 * Try EventTrigger with your own wallet: a test market on Base that only you can resolve, an escrow
 * on Unichain that pays you on Base if it resolves YES and refunds you if NO, then the result,
 * timed from the result's block.
 */
export function TriggerDemo() {
  const wallet = useWallet();
  const account = wallet.status === "connected" ? wallet.address : undefined;
  const market = conditions?.market;
  const trigger = conditions?.eventTrigger;
  const [saved, setSaved] = useState<Saved>({});
  const [amountText, setAmountText] = useState("10");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // the finished run's market and escrow, shown until "Try again"
  const [last, setLast] = useState<Saved | null>(null);

  useEffect(() => {
    if (!account) return;
    setSaved(load(account));
    setOutcome(null);
    setLast(null);
    setConfirmed(false);
  }, [account]);

  const remember = (s: Saved) => {
    setSaved(s);
    if (account) save(account, s);
  };

  // Once an escrow is open, wait for the hub to confirm it on its origin (about 60 s).
  useEffect(() => {
    const id = saved.order?.id;
    if (!id || confirmed) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        try {
          const s = await lasnaClient.readContract({ address: HUB, abi: hubStandingAbi, functionName: "standing", args: [id] });
          if (s[6]) {
            setConfirmed(true);
            return;
          }
          if (s[3]) return; // already ended
        } catch {}
        await sleep(2000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [saved.order?.id, confirmed]);

  if (!market || !trigger) return null;
  let amount: bigint | undefined;
  try {
    amount = parseUnits(amountText.trim() || "0", 6);
  } catch {
    amount = undefined;
  }
  const amountOk = amount !== undefined && amount >= 1_000_000n && amount <= 100_000_000n;

  const run = async (label: string, job: () => Promise<void>) => {
    setError(null);
    setBusy(label);
    try {
      await job();
    } catch (e) {
      setError(rejected(e) ? "You declined it in your wallet. Nothing was sent." : e instanceof Error ? e.message.split("\n")[0]! : String(e));
    } finally {
      setBusy(null);
    }
  };

  const createMarket = () =>
    run("Create in wallet", async () => {
      const base = LEGS.base;
      await switchTo(base);
      const wc = await walletClient(base);
      const hash = await wc.writeContract({ account: account!, chain: base.chain, address: market, abi: marketAbi, functionName: "create", args: ["Pay on a result: a Clearline demo"] });
      setBusy("Creating");
      const receipt = await sent("base", hash);
      const [c] = parseEventLogs({ abi: marketAbi, eventName: "Created", logs: receipt.logs });
      remember({ market: { id: c!.args.marketId.toString(), tx: hash, block: receipt.blockNumber.toString() } });
      setOutcome(null);
      setConfirmed(false);
    });

  const escrow = () =>
    run("Approve in wallet", async () => {
      const uni = LEGS.uni;
      const m = saved.market!;
      await switchTo(uni);
      const wc = await walletClient(uni);
      const allowed = await clients.uni.readContract({ address: uni.usdc, abi: erc20Abi, functionName: "allowance", args: [account!, uni.spoke] });
      if (allowed < amount!) {
        const h = await wc.writeContract({ account: account!, chain: uni.chain, address: uni.usdc, abi: erc20Abi, functionName: "approve", args: [uni.spoke, amount!] });
        setBusy("Approving");
        await sent("uni", h);
      }
      const rule = encodeAbiParameters(RULE, [BigInt(LEGS.base.chain.id), market, RESOLVED, BigInt(m.id), 4, EQ, YES, true, Number(m.block)]);
      const lockedUntil = BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS);
      setBusy("Escrow in wallet");
      const lasnaFrom = (await lasnaClient.getBlockNumber()) - 5n;
      const hash = await wc.writeContract({
        account: account!,
        chain: uni.chain,
        address: uni.spoke,
        abi: standingAbi,
        functionName: "openStanding",
        args: [BigInt(LEGS.base.chain.id), account!, amount!, trigger, rule, "0x", lockedUntil],
      });
      setBusy("Escrowing");
      const receipt = await sent("uni", hash);
      const [o] = parseEventLogs({ abi: standingAbi, eventName: "StandingOpened", logs: receipt.logs });
      remember({ ...saved, order: { id: o!.args.standingId, tx: hash, amount: amount!.toString(), lasnaFrom: lasnaFrom.toString() } });
    });

  const resolve = (pay: boolean) =>
    run(pay ? "Resolve YES in wallet" : "Resolve NO in wallet", async () => {
      const base = LEGS.base;
      const m = saved.market!;
      const o = saved.order!;
      await switchTo(base);
      const wc = await walletClient(base);
      const uniFrom = (await clients.uni.getBlockNumber()) - 5n;
      const hash = await wc.writeContract({ account: account!, chain: base.chain, address: market, abi: marketAbi, functionName: "resolve", args: [BigInt(m.id), pay ? YES : NO] });
      setBusy("Resolving");
      const receipt = await sent("base", hash);
      setOutcome({ pay, resolveTx: hash });
      setBusy("Waiting for the outcome");
      const lasnaFrom = BigInt(o.lasnaFrom);
      const resolvedAt = (await clients.base.getBlock({ blockNumber: receipt.blockNumber })).timestamp;
      const decided = until(async () => (await lasnaClient.getLogs({ address: trigger, event: triggerAbi[0], args: { standingId: o.id }, fromBlock: lasnaFrom }))[0]?.transactionHash ?? undefined, 500, 60_000);
      if (pay) {
        const released = await until(async () => (await lasnaClient.getLogs({ address: HUB, event: releasedAbi[0], args: { standingId: o.id }, fromBlock: lasnaFrom }))[0], 400, 60_000);
        if (!released) throw new Error("No payout yet. It may still come: check the explorer.");
        const paid = await until(
          async () => (await clients.base.getLogs({ address: LEGS.base.spoke, event: deliveredEvent, args: { orderId: released.args.orderId }, fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber + 180n }))[0],
          400,
          60_000,
        );
        if (!paid) throw new Error("No payout yet. It may still come: check the explorer.");
        setOutcome({ pay, resolveTx: hash, decided: await decided, outcomeTx: paid.transactionHash!, amount: paid.args.amountOut, blocks: Number(paid.blockNumber! - receipt.blockNumber) });
      } else {
        const refunded = await until(async () => (await clients.uni.getLogs({ address: LEGS.uni.spoke, event: refundedAbi[0], args: { standingId: o.id }, fromBlock: uniFrom }))[0], 500, 90_000);
        if (!refunded) throw new Error("No refund yet. It may still come: check the explorer.");
        const at = (await clients.uni.getBlock({ blockNumber: refunded.blockNumber! })).timestamp;
        setOutcome({ pay, resolveTx: hash, decided: await decided, outcomeTx: refunded.transactionHash!, amount: refunded.args.amount, seconds: Number(at - resolvedAt) });
      }
      setLast(saved);
      remember({});
    });

  const connected = wallet.status === "connected";
  const view = last ?? saved;
  const shownAmount = view.order ? formatUsdc(BigInt(view.order.amount)) : amountOk ? formatUsdc(amount!) : "the";
  const who = account ? `you (${shortHash(account)})` : "you";
  const step = !view.market ? 1 : !view.order ? 2 : 3;
  const action = (label: string, onClick: () => void, disabled = false) =>
    connected ? (
      <button type="button" className={`${w.primary} ${w.ink}`} onClick={onClick} disabled={!!busy || disabled}>
        {busy ?? label}
      </button>
    ) : (
      <ConnectButton className={`${w.primary} ${w.ink}`} />
    );

  return (
    <div className={t.demo}>
      <ol className={t.steps}>
        <li data-done={step > 1} data-current={step === 1}>
          <h4>A market on Base</h4>
          <p>A test market on Base Sepolia. Only the wallet that creates it can resolve it.</p>
          {view.market ? (
            <p className={t.done}>
              Market {view.market.id}{" "}
              <a href={txUrl("base", view.market.tx)} target="_blank" rel="noreferrer">
                created <External size={14} />
              </a>
            </p>
          ) : (
            action("Create a market", () => void createMarket())
          )}
        </li>
        <li data-done={step > 2} data-current={step === 2}>
          <h4>An escrow on Unichain, with the rule</h4>
          <p>The rule goes into the order you sign. EventTrigger, a contract on Reactive Network, keeps it and watches the market.</p>
          {view.market ? (
            <dl className={`${w.facts} ${t.rule}`}>
              <dt>If market {view.market.id} resolves YES</dt>
              <dd>
                {shownAmount} USDC paid to {who} on Base Sepolia
                <small>less the route fee</small>
              </dd>
              <dt>If it resolves NO</dt>
              <dd>{shownAmount} USDC back to you on Unichain Sepolia</dd>
              <dt>Until then</dt>
              <dd>Held in the Unichain vault, locked for an hour: you cannot cancel it before then</dd>
            </dl>
          ) : null}
          {view.order ? (
            <p className={t.done}>
              {formatUsdc(BigInt(view.order.amount))} USDC{" "}
              <a href={txUrl("uni", view.order.tx)} target="_blank" rel="noreferrer">
                escrowed <External size={14} />
              </a>
            </p>
          ) : step === 2 ? (
            <div className={t.row}>
              <label className={w.field}>
                <span className={w.label}>Amount</span>
                <span className={w.input}>
                  <input inputMode="decimal" autoComplete="off" spellCheck={false} value={amountText} onChange={(e) => setAmountText(e.target.value)} disabled={!!busy} />
                  <span>USDC</span>
                </span>
              </label>
              {action("Escrow", () => void escrow(), !amountOk)}
            </div>
          ) : null}
        </li>
        <li data-done={!!outcome?.outcomeTx} data-current={step === 3}>
          <h4>The result</h4>
          <p>Resolve the market. Nobody sends anything after that: EventTrigger sees the result on Reactive Network and pays or refunds.</p>
          {step === 3 && !outcome ? (
            confirmed ? (
              <div className={t.pair}>
                {connected ? (
                  <>
                    <div className={t.choice}>
                      <button type="button" className={`${w.primary} ${w.ink}`} onClick={() => void resolve(true)} disabled={!!busy}>
                        {busy && busy.includes("YES") ? busy : "Resolve YES"}
                      </button>
                      <p>Pays you {shownAmount} USDC on Base</p>
                    </div>
                    <div className={t.choice}>
                      <button type="button" className={`${w.primary} ${w.ink}`} onClick={() => void resolve(false)} disabled={!!busy}>
                        {busy && busy.includes("NO") ? busy : "Resolve NO"}
                      </button>
                      <p>Refunds you {shownAmount} USDC on Unichain</p>
                    </div>
                  </>
                ) : (
                  <ConnectButton className={`${w.primary} ${w.ink}`} />
                )}
              </div>
            ) : (
              <p className={w.wait} role="status">
                Unichain is confirming the escrow, about a minute. The result can be sent once it has.
              </p>
            )
          ) : null}
        </li>
      </ol>
      {error ? (
        <p className={w.problem} role="alert">
          {error}
        </p>
      ) : null}
      {outcome ? <Race outcome={outcome} waiting={!outcome.outcomeTx} /> : null}
      {outcome?.outcomeTx ? (
        <button
          type="button"
          className={`${w.secondary} ${t.again}`}
          onClick={() => {
            setLast(null);
            setOutcome(null);
            setConfirmed(false);
          }}
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** The result, replayed at real speed from its blocks: the market's result at 0, the outcome at the measured time. */
function Race({ outcome, waiting }: { outcome: Outcome; waiting: boolean }) {
  const seconds = outcome.blocks !== undefined ? Math.round(outcome.blocks * 2) / 10 : (outcome.seconds ?? 0);
  const field = useRef<HTMLDivElement>(null);
  const [landed, setLanded] = useState(false);

  useEffect(() => {
    const el = field.current;
    if (!el || waiting) return;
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
  }, [waiting, seconds]);

  const mark = (
    <span className={`${track.mark} ${t.mark}`}>
      <b>{seconds.toFixed(1)}&nbsp;s</b>
      <span>
        {outcome.pay ? "paid" : "refunded"}
        {outcome.amount !== undefined ? ` ${formatUsdc(outcome.amount)} USDC` : ""}
      </span>
    </span>
  );
  const run = (
    <div className={track.run} data-landed={landed} style={{ "--until": seconds } as React.CSSProperties}>
      <span className={track.bar} />
      <span className={track.finish} />
      {mark}
    </div>
  );

  return (
    <div className={`${w.strip} ${t.strip}`} aria-live="polite">
      <ul className={`${track.links} ${t.links}`}>
        <li>
          <a href={txUrl("base", outcome.resolveTx)} target="_blank" rel="noreferrer">
            Resolved {outcome.pay ? "YES" : "NO"} <External size={14} />
          </a>
        </li>
        {outcome.decided ? (
          <li>
            <a href={txUrl("lasna", outcome.decided)} target="_blank" rel="noreferrer">
              EventTrigger decides <External size={14} />
            </a>
          </li>
        ) : null}
        {outcome.outcomeTx ? (
          <li>
            <a href={txUrl(outcome.pay ? "base" : "uni", outcome.outcomeTx)} target="_blank" rel="noreferrer">
              {outcome.pay ? "Paid on Base" : "Refunded on Unichain"} <External size={14} />
            </a>
          </li>
        ) : (
          <li>Waiting for the outcome</li>
        )}
      </ul>
      <div className={track.field} ref={field} style={{ "--span": SPAN } as React.CSSProperties}>
        <Ruler span={SPAN} step={1} />
        <ol className={track.lanes} data-last="true">
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">1</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Base Sepolia</span>
              <span>{outcome.pay ? "The market, and you." : "The market."}</span>
            </div>
            <div className={track.course}>
              <span className={styles.tick} data-label="Result" data-place="below" style={{ "--at": 0 } as React.CSSProperties} />
              {outcome.pay && !waiting ? run : null}
            </div>
          </li>
          <li className={`${track.row} ${track.lane} ${styles.infield}`}>
            <span className={`${track.plate} ${styles.ghost}`} aria-hidden="true">RN</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Reactive</span>
              <span>EventTrigger tests the result and {outcome.pay ? "pays" : "refunds"}.</span>
            </div>
            <div className={track.course} />
          </li>
          <li className={`${track.row} ${track.lane}`}>
            <span className={track.plate} aria-hidden="true">2</span>
            <div className={track.who}>
              <span className={`track-voice ${track.name}`}>Unichain Sepolia</span>
              <span>Your escrow.</span>
            </div>
            <div className={track.course}>{!outcome.pay && !waiting ? run : null}</div>
          </li>
        </ol>
      </div>
    </div>
  );
}
