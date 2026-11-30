"use client";

import { useEffect, useState } from "react";
import { encodeAbiParameters, getAddress, isAddress, parseAbi, parseEventLogs, parseUnits, toEventSelector, type Address, type Hex } from "viem";
import { erc20Abi, standingAbi } from "@/lib/abi";
import { clients, lasnaClient } from "@/lib/clients";
import { HUB, LEGS, direction, other, type LegKey } from "@/lib/config";
import { formatUsdc, shortHash } from "@/lib/format";
import { conditions } from "@/lib/recorded";
import { useRoute } from "@/lib/route";
import { quote, sendTransfer, watchTransfer, type Transfer } from "@/lib/transfer";
import { rejected, switchTo, useWallet, walletClient } from "@/lib/wallet";
import { ConnectButton } from "./ConnectButton";
import { External } from "./Icons";
import { Relay, type Stop } from "./Reach";
import w from "./work.module.css";
import t from "./TriggerDemo.module.css";

const planAbi = parseAbi(["function plans(bytes32) view returns (uint128,uint48,uint32,uint8,uint8,uint8,bool,bool,bytes32,uint256)"]);
const releasedEvent = parseAbi(["event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)"])[0];
const deliveredEvent = parseAbi(["event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)"])[0];
const DELIVERED = BigInt(toEventSelector("Delivered(bytes32,address,uint256,address)"));
const RULE = [
  { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
  { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" },
] as const;
const ANY = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn;
const EQ = 0;
/** Topic 2 of a vault's Delivered: the address paid. */
const RECIPIENT_FIELD = 2;
const LISTENING = 1;
const REFUSED = 3;
const LOCK_SECONDS = 3600;
/** Base's block time, for timing two payments that both land on Base. */
const BASE_BLOCK_SECONDS = 0.2;
const SHORT: Record<LegKey, string> = { base: "Base", uni: "Unichain" };
const CHAINS: LegKey[] = ["base", "uni"];

/** One "pay when someone is paid" order: whose payment, on which chain, and who it pays where. */
type Escrow = { id: Hex; tx: Hex; amount: string; watched: Address; watchOn: LegKey; recipient: Address; payOn: LegKey; lasnaFrom: string };
type Next = { decided: Hex; trigger?: Hex; paid: Hex; amount: bigint; seconds?: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const key = (account: Address) => `clearline:trigger:paid:${account.toLowerCase()}`;
function load(account: Address): Escrow | undefined {
  try {
    return (JSON.parse(localStorage.getItem(key(account)) ?? "null") as Escrow | null) ?? undefined;
  } catch {
    return undefined;
  }
}
function save(account: Address, e: Escrow | undefined) {
  try {
    if (e) localStorage.setItem(key(account), JSON.stringify(e));
    else localStorage.removeItem(key(account));
  } catch {}
}
const message = (e: unknown) => (rejected(e) ? "You declined it in your wallet. Nothing was sent." : e instanceof Error ? e.message.split("\n")[0]! : String(e));
const parse = (text: string) => {
  try {
    return parseUnits(text.trim() || "0", 6);
  } catch {
    return undefined;
  }
};

/** Base or Unichain, as two buttons. */
function ChainPick({ value, onChange, label, disabled }: { value: LegKey; onChange: (c: LegKey) => void; label: string; disabled: boolean }) {
  return (
    <div className={w.segmented} role="group" aria-label={label}>
      {CHAINS.map((c) => (
        <button key={c} type="button" aria-pressed={value === c} onClick={() => onChange(c)} disabled={disabled}>
          {SHORT[c]}
        </button>
      ))}
    </div>
  );
}

/**
 * Pay someone when an address is paid, with your own wallet. The rule is "this chain's Clearline vault
 * pays this address"; the money waits on the other chain from the one it pays on. Any payment to that
 * address sets it off; to see it at once, the page sends that address USDC with Clearline.
 */
export function PaidDemo({ blocked }: { blocked?: string }) {
  const wallet = useWallet();
  const route = useRoute();
  const account = wallet.status === "connected" ? wallet.address : undefined;
  const trigger = conditions?.eventTrigger;
  const [escrow, setEscrow] = useState<Escrow | undefined>();
  const [watchText, setWatchText] = useState("");
  const [watchOn, setWatchOn] = useState<LegKey>("base");
  const [payTo, setPayTo] = useState("");
  const [payOn, setPayOn] = useState<LegKey>("base");
  const [amountText, setAmountText] = useState("3");
  const [sendText, setSendText] = useState("2");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [transfer, setTransfer] = useState<Transfer | undefined>();
  const [paidFirst, setPaidFirst] = useState<{ tx: Hex; seconds?: number } | undefined>();
  const [next, setNext] = useState<Next | undefined>();

  const reset = () => {
    setReady(false);
    setTransfer(undefined);
    setPaidFirst(undefined);
    setNext(undefined);
  };

  useEffect(() => {
    if (!account) return;
    setEscrow(load(account));
    setWatchText((v) => v || account);
    reset();
  }, [account]);

  // Ready once the hub has confirmed the money set aside and EventTrigger is listening for the rule.
  useEffect(() => {
    if (!escrow || !trigger || ready) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        try {
          const plan = await lasnaClient.readContract({ address: trigger, abi: planAbi, functionName: "plans", args: [escrow.id] });
          if (plan[5] === LISTENING && plan[7]) return setReady(true);
          if (plan[5] === REFUSED) return setError("EventTrigger refused the rule. The money stays yours: cancel it after the lock.");
          if (plan[5] > REFUSED) return setReady(true); // already paid out: the watch below finds it
        } catch {}
        await sleep(2000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [escrow, trigger, ready]);

  // The payment sent from this page: the event, once it lands.
  useEffect(() => {
    if (!transfer || paidFirst) return;
    return watchTransfer(transfer, (tr) => {
      if (tr.paid) setPaidFirst({ tx: tr.paid.tx, seconds: tr.paid.seconds });
    });
  }, [transfer, paidFirst]);

  // The payment it sets off: EventTrigger releases the money set aside, and the pool pays the recipient.
  useEffect(() => {
    if (!escrow || !ready || next) return;
    let stop = false;
    const watchClient = clients[escrow.watchOn];
    const payClient = clients[escrow.payOn];
    void (async () => {
      while (!stop) {
        try {
          const released = (await lasnaClient.getLogs({ address: HUB, event: releasedEvent, args: { standingId: escrow.id }, fromBlock: BigInt(escrow.lasnaFrom) }))[0];
          if (released) {
            const head = await payClient.getBlockNumber();
            const paid = (await payClient.getLogs({ address: LEGS[escrow.payOn].spoke, event: deliveredEvent, args: { orderId: released.args.orderId }, fromBlock: head - 180n, toBlock: head }))[0];
            if (paid) {
              const paidBlock = await payClient.getBlock({ blockNumber: paid.blockNumber! });
              // the payment to the watched address that set it off: the last one before this payout
              const watchHead = await watchClient.getBlockNumber();
              const first = (
                await watchClient.getLogs({ address: LEGS[escrow.watchOn].spoke, event: deliveredEvent, args: { recipient: escrow.watched }, fromBlock: watchHead - 180n, toBlock: watchHead })
              ).filter((l) => l.transactionHash !== paid.transactionHash).at(-1);
              let seconds: number | undefined;
              if (first) {
                if (escrow.watchOn === "base" && escrow.payOn === "base") seconds = Number(paid.blockNumber! - first.blockNumber!) * BASE_BLOCK_SECONDS;
                else seconds = Number(paidBlock.timestamp - (await watchClient.getBlock({ blockNumber: first.blockNumber! })).timestamp);
              }
              setNext({ decided: released.transactionHash!, trigger: first?.transactionHash ?? undefined, paid: paid.transactionHash!, amount: paid.args.amountOut!, seconds });
              if (account) save(account, undefined);
              return;
            }
          }
        } catch {}
        await sleep(500);
      }
    })();
    return () => {
      stop = true;
    };
  }, [escrow, ready, next, account]);

  if (!trigger) return null;

  const hold = other(payOn); // the money waits on the other chain from the one it pays on
  const amount = parse(amountText);
  const toSend = parse(sendText);
  const amountOk = amount !== undefined && amount >= 1_000_000n && amount <= 100_000_000n;
  const watched = isAddress(watchText.trim()) ? getAddress(watchText.trim()) : undefined;
  const recipient = isAddress(payTo.trim()) ? getAddress(payTo.trim()) : undefined;
  const same = !!watched && !!recipient && watched === recipient && watchOn === payOn;

  // Step 2 sends the watched address USDC with Clearline, into the chain being watched.
  const e = escrow;
  const sendFrom = e ? other(e.watchOn) : other(watchOn);
  const dir = route.state?.directions[direction(sendFrom)];
  const q = dir && toSend !== undefined && toSend > 0n ? quote(dir, toSend) : undefined;
  const sendProblem = !q ? undefined : (q.blocked ?? (q.queues ? `${LEGS[other(sendFrom)].name}'s pool can't pay that much right now. Try a smaller amount.` : undefined));

  const name = (a: Address | undefined) => (!a ? "the address you give" : account && a.toLowerCase() === account.toLowerCase() ? "you" : shortHash(a));
  const shownAmount = e ? formatUsdc(BigInt(e.amount)) : amountOk ? formatUsdc(amount!) : "The";
  const shownWatched = name(e?.watched ?? watched);
  const shownWatchOn = LEGS[e?.watchOn ?? watchOn].name;
  const shownPayee = name(e?.recipient ?? recipient);
  const shownPayOn = LEGS[e?.payOn ?? payOn].name;
  const shownHold = LEGS[e ? other(e.payOn) : hold].name;
  const isYou = shownWatched === "you";

  const setAside = async () => {
    setError(null);
    setBusy("Approve in wallet");
    try {
      const leg = LEGS[hold];
      await switchTo(leg);
      const wc = await walletClient(leg);
      const allowed = await clients[hold].readContract({ address: leg.usdc, abi: erc20Abi, functionName: "allowance", args: [account!, leg.spoke] });
      if (allowed < amount!) {
        const h = await wc.writeContract({ account: account!, chain: leg.chain, address: leg.usdc, abi: erc20Abi, functionName: "approve", args: [leg.spoke, amount!] });
        setBusy("Approving");
        await clients[hold].waitForTransactionReceipt({ hash: h });
      }
      // Payments from now on count; older ones never do.
      const fromBlock = await clients[watchOn].getBlockNumber();
      const rule = encodeAbiParameters(RULE, [BigInt(LEGS[watchOn].chain.id), LEGS[watchOn].spoke, DELIVERED, ANY, RECIPIENT_FIELD, EQ, BigInt(watched!), false, Number(fromBlock)]);
      const lasnaFrom = (await lasnaClient.getBlockNumber()) - 5n;
      setBusy("Confirm in wallet");
      const hash = await wc.writeContract({
        account: account!,
        chain: leg.chain,
        address: leg.spoke,
        abi: standingAbi,
        functionName: "openStanding",
        args: [BigInt(LEGS[payOn].chain.id), recipient!, amount!, trigger, rule, "0x", BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS)],
      });
      setBusy("Setting aside");
      const receipt = await clients[hold].waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      const [o] = parseEventLogs({ abi: standingAbi, eventName: "StandingOpened", logs: receipt.logs });
      const made: Escrow = { id: o!.args.standingId, tx: hash, amount: amount!.toString(), watched: watched!, watchOn, recipient: recipient!, payOn, lasnaFrom: lasnaFrom.toString() };
      setEscrow(made);
      reset();
      save(account!, made);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  };

  const setOff = async () => {
    setError(null);
    setBusy("Checking");
    try {
      const leg = LEGS[sendFrom];
      await switchTo(leg);
      const wc = await walletClient(leg);
      const tr = await sendTransfer(wc, { from: sendFrom, amount: toSend!, minAmountOut: q!.amountOut, recipient: e!.watched }, (phase) =>
        setBusy(phase === "approving" ? "Approve in wallet" : phase === "confirming" ? "Confirm in wallet" : phase === "waiting" ? "Sending" : "Checking"),
      );
      setTransfer(tr);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  };

  const connected = wallet.status === "connected";
  const step = !e ? 1 : next ? 4 : transfer ? 3 : 2;

  let stops: Stop[] = [];
  if (next && e) {
    const first = paidFirst?.tx ?? next.trigger;
    stops = [
      ...(transfer ? [{ lane: sendFrom, at: 8, text: `USDC sent from ${SHORT[sendFrom]} to ${name(e.watched)}.`, tx: { chain: sendFrom, tx: transfer.openTx }, link: "Sent" } satisfies Stop] : []),
      ...(first
        ? [
            {
              lane: e.watchOn,
              at: 36,
              text: `${isYou ? "You are" : `${name(e.watched)} is`} paid on ${SHORT[e.watchOn]}${paidFirst?.seconds !== undefined ? "," : "."}`,
              time: paidFirst?.seconds !== undefined ? `${paidFirst.seconds} s after it was sent.` : undefined,
              tx: { chain: e.watchOn, tx: first },
              link: "Payment",
            } satisfies Stop,
          ]
        : []),
      { lane: "rn", at: 64, text: "Reactive Network sees that payment and says pay.", tx: { chain: "lasna", tx: next.decided }, link: "Decision" },
      {
        lane: e.payOn,
        at: 92,
        text: `${name(e.recipient)} is paid ${formatUsdc(next.amount)} USDC on ${SHORT[e.payOn]}${next.seconds !== undefined ? "," : "."}`,
        time: next.seconds !== undefined ? `${next.seconds.toFixed(e.watchOn === "base" && e.payOn === "base" ? 1 : 0)} s after.` : undefined,
        tx: { chain: e.payOn, tx: next.paid },
        link: "Payment",
      },
    ];
  }

  return (
    <div className={t.demo}>
      <ol className={t.steps}>
        <li data-done={step > 1} data-current={step === 1}>
          <h4>Set money aside</h4>
          <p>Choose whose payment sets it off, and who gets paid. Your USDC waits in Clearline&rsquo;s vault until then.</p>
          <dl className={`${w.facts} ${t.rule}`}>
            <dt>
              When {shownWatched === "you" ? "you are" : `${shownWatched} is`} paid on {shownWatchOn}
            </dt>
            <dd>
              {shownAmount} USDC paid to {shownPayee} on {shownPayOn}
              <small>less the route fee</small>
            </dd>
            <dt>Until then</dt>
            <dd>
              Held in the vault on {shownHold}. Locked for an hour; after that you can cancel and take it back
              <small>Any Clearline payment to that address on {shownWatchOn} sets it off, whoever sends it. Plain token transfers don&rsquo;t count</small>
            </dd>
          </dl>
          {!e ? (
            <div className={t.form}>
              <div className={t.row}>
                <label className={`${w.field} ${t.address}`}>
                  <span className={w.label}>When this address is paid</span>
                  <span className={w.input}>
                    <input autoComplete="off" spellCheck={false} placeholder="0x…" value={watchText} onChange={(ev) => setWatchText(ev.target.value)} disabled={!!busy} />
                  </span>
                </label>
                <div className={w.field}>
                  <span className={w.label}>On</span>
                  <ChainPick value={watchOn} onChange={setWatchOn} label="The chain it is paid on" disabled={!!busy} />
                </div>
              </div>
              <div className={t.row}>
                <label className={`${w.field} ${t.address}`}>
                  <span className={w.label}>Pay to</span>
                  <span className={w.input}>
                    <input autoComplete="off" spellCheck={false} placeholder="0x…" value={payTo} onChange={(ev) => setPayTo(ev.target.value)} disabled={!!busy} />
                  </span>
                </label>
                <div className={w.field}>
                  <span className={w.label}>On</span>
                  <ChainPick value={payOn} onChange={setPayOn} label="The chain they are paid on" disabled={!!busy} />
                </div>
              </div>
              <div className={t.row}>
                <label className={w.field}>
                  <span className={w.label}>Amount, held on {SHORT[hold]}</span>
                  <span className={w.input}>
                    <input inputMode="decimal" autoComplete="off" spellCheck={false} value={amountText} onChange={(ev) => setAmountText(ev.target.value)} disabled={!!busy} />
                    <span>USDC</span>
                  </span>
                </label>
                {connected ? (
                  <button type="button" className={`${w.primary} ${w.ink}`} onClick={() => void setAside()} disabled={!!busy || !!blocked || !amountOk || !watched || !recipient || same}>
                    {busy ?? "Set aside"}
                  </button>
                ) : (
                  <ConnectButton className={`${w.primary} ${w.ink}`} />
                )}
              </div>
              {same ? <p className={w.wait}>Pay someone other than the address you are waiting on, or the payment would only wait for itself.</p> : null}
              {blocked ? <p className={w.wait}>{blocked}</p> : null}
            </div>
          ) : (
            <p className={t.done}>
              {shownAmount} USDC for {shownPayee}{" "}
              <a href={`${LEGS[e.payOn === "base" ? "uni" : "base"].explorer}/tx/${e.tx}`} target="_blank" rel="noreferrer">
                set aside on {shownHold} <External size={14} />
              </a>
            </p>
          )}
        </li>

        <li data-done={step > 2} data-current={step === 2}>
          <h4>Set it off</h4>
          <p>
            Any Clearline payment to {isYou ? "you" : shownWatched} on {shownWatchOn} sets it off, whoever sends it. To see it now, send {isYou ? "yourself" : "them"} USDC
            from {LEGS[sendFrom].name} here.
          </p>
          {step === 2 ? (
            ready ? (
              <div className={t.form}>
                <div className={t.row}>
                  <label className={w.field}>
                    <span className={w.label}>Send {isYou ? "yourself" : shownWatched}</span>
                    <span className={w.input}>
                      <input inputMode="decimal" autoComplete="off" spellCheck={false} value={sendText} onChange={(ev) => setSendText(ev.target.value)} disabled={!!busy} />
                      <span>USDC</span>
                    </span>
                  </label>
                  <button type="button" className={w.primary} onClick={() => void setOff()} disabled={!!busy || !!blocked || !q || !!sendProblem}>
                    {busy ?? `Send on ${SHORT[e!.watchOn]}`}
                  </button>
                </div>
                {sendProblem ? <p className={w.wait}>{sendProblem}</p> : null}
                <p className={w.wait} role="status">
                  Ready: EventTrigger is listening. A payment from anywhere else works too; this page will show it.
                </p>
              </div>
            ) : (
              <p className={w.wait} role="status">
                {LEGS[e ? other(e.payOn) : hold].name} is confirming the money you set aside, about a minute. Then this step opens.
              </p>
            )
          ) : null}
          {step > 2 && transfer ? (
            <p className={t.done}>
              {formatUsdc(transfer.order.amount)} USDC{" "}
              <a href={`${LEGS[sendFrom].explorer}/tx/${transfer.openTx}`} target="_blank" rel="noreferrer">
                sent from {LEGS[sendFrom].name} <External size={14} />
              </a>
            </p>
          ) : null}
        </li>

        <li data-done={step > 3} data-current={step === 3}>
          <h4>Watch it happen</h4>
          <p>Nobody signs anything now. The payment lands, Reactive Network sees it, and {shownPayee} is paid.</p>
          {step === 3 ? (
            <p className={t.live} role="status">
              {!paidFirst ? `Waiting for the payment to land on ${shownWatchOn}…` : `${isYou ? "You were" : `${shownWatched} was`} paid. Reactive Network is deciding…`}
            </p>
          ) : null}
        </li>
      </ol>
      {error ? (
        <p className={w.problem} role="alert">
          {error}
        </p>
      ) : null}
      {next && e ? (
        <div className={`${w.strip} ${t.relay}`}>
          <Relay
            only={["base", "rn", "uni"]}
            label={`A payment to ${name(e.watched)} on ${SHORT[e.watchOn]} set off ${formatUsdc(next.amount)} USDC to ${name(e.recipient)} on ${SHORT[e.payOn]}.`}
            notes={{ [other(e.payOn)]: `${formatUsdc(BigInt(e.amount))} USDC held` }}
            stops={stops}
          />
        </div>
      ) : null}
      {next ? (
        <button
          type="button"
          className={`${w.secondary} ${t.again}`}
          onClick={() => {
            setEscrow(undefined);
            reset();
          }}
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}
