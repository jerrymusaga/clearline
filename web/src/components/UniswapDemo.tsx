"use client";

import { useEffect, useState } from "react";
import { encodeAbiParameters, formatEther, getAddress, isAddress, keccak256, parseAbi, parseEventLogs, parseUnits, toHex, type Address, type Hex } from "viem";
import { erc20Abi, standingAbi } from "@/lib/abi";
import { clients, lasnaClient } from "@/lib/clients";
import { HUB, LEGS } from "@/lib/config";
import { formatUsdc, shortHash } from "@/lib/format";
import { conditions } from "@/lib/recorded";
import { rejected, switchTo, useWallet, walletClient } from "@/lib/wallet";
import { ConnectButton } from "./ConnectButton";
import { External } from "./Icons";
import { Relay, type Stop } from "./Reach";
import w from "./work.module.css";
import t from "./TriggerDemo.module.css";

const STATE_VIEW: Address = "0x571291b572ed32ce6751a2cb2486ebee8defb9b4"; // Uniswap v4 StateView, Base Sepolia
const stateAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);
const planAbi = parseAbi(["function plans(bytes32) view returns (uint128,uint48,uint32,uint8,uint8,uint8,bool,bool,bytes32,uint256)"]);
const decidedEvent = parseAbi(["event Decided(bytes32 indexed standingId, bool pay, uint256 observed)"])[0];
const releasedEvent = parseAbi(["event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)"])[0];
const deliveredEvent = parseAbi(["event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)"])[0];
const swapEvent = parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"])[0];
const receiverEvents = parseAbi([
  "event Swapped(bytes32 indexed orderId, address indexed recipient, address tokenOut, uint256 usdcIn, uint256 amountOut)",
  "event PaidInUsdc(bytes32 indexed orderId, address indexed recipient, uint256 amount, bytes reason)",
]);
const KEY = { type: "tuple", components: [
  { name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" },
] } as const;
const RULE = [
  { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
  { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" },
] as const;
const SWAP_TOPIC = BigInt(keccak256(toHex("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)")));
/** EventTrigger's numbering: 4 + data word. The Swap event's price (sqrtPriceX96) is data word 2. */
const PRICE_FIELD = 6;
const LT = 2;
const LISTENING = 1;
const REFUSED = 3;
const LOCK_SECONDS = 3600;

type Order = { id: Hex; tx: Hex; amount: string; line: string; recipient: Address; asEth: boolean; lasnaFrom: string };
type Outcome = { trade: Hex; price: bigint; decided: Hex; paid: Hex; blocks: number; eth?: bigint; usdc?: bigint };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const store = (account: Address) => `clearline:trigger:uniswap:${account.toLowerCase()}`;
function load(account: Address): Order | undefined {
  try {
    return (JSON.parse(localStorage.getItem(store(account)) ?? "null") as Order | null) ?? undefined;
  } catch {
    return undefined;
  }
}
function save(account: Address, o: Order | undefined) {
  try {
    if (o) localStorage.setItem(store(account), JSON.stringify(o));
    else localStorage.removeItem(store(account));
  } catch {}
}
const isqrt = (n: bigint) => {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) [x, y] = [y, (y + n / y) / 2n];
  return x;
};
/** The pool's sqrtPriceX96 for an ETH price in USD (8 decimals): USDC (6 dp) per ETH (18 dp). */
const sqrtFor = (usd8: bigint) => isqrt((usd8 * 10n ** 6n * 2n ** 192n) / (10n ** 8n * 10n ** 18n));
const usdFor = (sqrt: bigint) => (sqrt * sqrt * 10n ** 8n * 10n ** 18n) / (2n ** 192n * 10n ** 6n);
export const dollars = (usd8: bigint) => `$${(Number(usd8) / 1e8).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const eth = (wei: bigint) => `${Number(formatEther(wei)).toFixed(5)} ETH`;

/** Our pool's ETH price, read from Uniswap's StateView every few seconds (USD, 8 decimals). */
export function useUniswapPrice(): bigint | undefined {
  const id = conditions?.uniswap?.poolId;
  const [price, setPrice] = useState<bigint>();
  useEffect(() => {
    if (!id) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        try {
          const [sqrt] = await clients.base.readContract({ address: STATE_VIEW, abi: stateAbi, functionName: "getSlot0", args: [id] });
          if (sqrt > 0n) setPrice(usdFor(sqrt));
        } catch {}
        await sleep(3000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [id]);
  return price;
}

/**
 * Buy the dip across chains, with your own wallet: USDC waits on Unichain; when ETH on a Uniswap v4 pool
 * on Base goes under your line, it is paid to you on Base, and with "arrive as ETH" it is swapped on
 * the same pool in the payout's transaction.
 */
export function UniswapDemo({ price, blocked }: { price?: bigint; blocked?: string }) {
  const wallet = useWallet();
  const account = wallet.status === "connected" ? wallet.address : undefined;
  const trigger = conditions?.eventTrigger;
  const uni = conditions?.uniswap;
  const [order, setOrder] = useState<Order | undefined>();
  const [lineText, setLineText] = useState("");
  const [payTo, setPayTo] = useState("");
  const [amountText, setAmountText] = useState("50");
  const [asEth, setAsEth] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | undefined>();
  // The payee's ETH on Base, read every two seconds: what it was when the money was set aside, and now.
  const [balance, setBalance] = useState<bigint | undefined>();
  const [start, setStart] = useState<bigint | undefined>();
  const watched = order?.recipient;
  useEffect(() => {
    if (!watched) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        try {
          setBalance(await clients.base.getBalance({ address: watched }));
        } catch {}
        await sleep(2000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [watched]);
  useEffect(() => {
    if (!order) setStart(undefined);
    else if (start === undefined && balance !== undefined && !outcome) setStart(balance);
  }, [order, balance, start, outcome]);

  useEffect(() => {
    if (!account) return;
    setOrder(load(account));
    setPayTo((v) => v || account);
    setReady(false);
    setOutcome(undefined);
  }, [account]);

  // A line 1% under the pool's price, once.
  useEffect(() => {
    if (price === undefined || lineText) return;
    setLineText(((Number(price) / 1e8) * 0.99).toFixed(2));
  }, [price, lineText]);

  // Armed once the hub has confirmed the escrow and EventTrigger is listening.
  useEffect(() => {
    if (!order || !trigger || ready) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        try {
          const plan = await lasnaClient.readContract({ address: trigger, abi: planAbi, functionName: "plans", args: [order.id] });
          if (plan[5] === LISTENING && plan[7]) return setReady(true);
          if (plan[5] === REFUSED) return setError("EventTrigger refused the rule. The money stays yours: cancel it after the lock.");
          if (plan[5] > REFUSED) return setReady(true);
        } catch {}
        await sleep(2000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [order, trigger, ready]);

  // Once a trade crosses the line: the release, the payout on Base, and what it arrived as.
  useEffect(() => {
    if (!order || !trigger || !uni || !ready || outcome) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        try {
          const released = (await lasnaClient.getLogs({ address: HUB, event: releasedEvent, args: { standingId: order.id }, fromBlock: BigInt(order.lasnaFrom) }))[0];
          if (released) {
            const head = await clients.base.getBlockNumber();
            const paid = (await clients.base.getLogs({ address: LEGS.base.spoke, event: deliveredEvent, args: { orderId: released.args.orderId }, fromBlock: head - 180n, toBlock: head }))[0];
            if (paid) {
              const decided = (await lasnaClient.getLogs({ address: trigger, event: decidedEvent, args: { standingId: order.id }, fromBlock: BigInt(order.lasnaFrom) }))[0];
              const observed = decided?.args.observed ?? 0n;
              const trades = await clients.base.getLogs({ address: uni.poolManager, event: swapEvent, args: { id: uni.poolId }, fromBlock: paid.blockNumber! - 180n, toBlock: paid.blockNumber! });
              const trade = trades.filter((l) => l.args.sqrtPriceX96 === observed).at(-1) ?? trades.at(-1);
              const receipt = await clients.base.getTransactionReceipt({ hash: paid.transactionHash! });
              const ev = parseEventLogs({ abi: receiverEvents, logs: receipt.logs })[0];
              setOutcome({
                trade: trade?.transactionHash ?? paid.transactionHash!,
                price: usdFor(observed || (trade?.args.sqrtPriceX96 ?? 0n)),
                decided: released.transactionHash!,
                paid: paid.transactionHash!,
                blocks: trade ? Number(paid.blockNumber! - trade.blockNumber!) : 0,
                eth: ev?.eventName === "Swapped" ? ev.args.amountOut : undefined,
                usdc: ev?.eventName === "PaidInUsdc" ? ev.args.amount : order.asEth ? undefined : paid.args.amountOut,
              });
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
  }, [order, trigger, uni, ready, outcome, account]);

  if (!trigger || !uni) return null;

  let amount: bigint | undefined;
  let line: bigint | undefined;
  try {
    amount = parseUnits(amountText.trim() || "0", 6);
  } catch {}
  try {
    line = parseUnits(lineText.trim() || "0", 8);
  } catch {}
  const amountOk = amount !== undefined && amount >= 1_000_000n && amount <= 100_000_000n;
  const lineOk = line !== undefined && line > 0n && (price === undefined || line < price);
  const recipient = isAddress(payTo.trim()) ? getAddress(payTo.trim()) : undefined;

  const setAside = async () => {
    setError(null);
    setBusy("Approve in wallet");
    try {
      const leg = LEGS.uni;
      await switchTo(leg);
      const wc = await walletClient(leg);
      const allowed = await clients.uni.readContract({ address: leg.usdc, abi: erc20Abi, functionName: "allowance", args: [account!, leg.spoke] });
      if (allowed < amount!) {
        const h = await wc.writeContract({ account: account!, chain: leg.chain, address: leg.usdc, abi: erc20Abi, functionName: "approve", args: [leg.spoke, amount!] });
        setBusy("Approving");
        await clients.uni.waitForTransactionReceipt({ hash: h });
      }
      const fromBlock = await clients.base.getBlockNumber();
      const rule = encodeAbiParameters(RULE, [BigInt(LEGS.base.chain.id), uni.poolManager, SWAP_TOPIC, BigInt(uni.poolId), PRICE_FIELD, LT, sqrtFor(line!), false, Number(fromBlock)]);
      // as ETH: paid to SwapOnArrival, which swaps on the pool and sends the ETH on, or the USDC if it can't get
      // at least 90% of what the amount buys at the line
      const minOut = (amount! * 10n ** 12n * 10n ** 8n * 9n) / (line! * 10n);
      const payout = asEth ? encodeAbiParameters([KEY, { type: "address" }, { type: "uint256" }], [uni.poolKey, recipient!, minOut]) : "0x";
      const lasnaFrom = (await lasnaClient.getBlockNumber()) - 5n;
      setBusy("Confirm in wallet");
      const hash = await wc.writeContract({
        account: account!,
        chain: leg.chain,
        address: leg.spoke,
        abi: standingAbi,
        functionName: "openStanding",
        args: [BigInt(LEGS.base.chain.id), asEth ? uni.swapOnArrival : recipient!, amount!, trigger, rule, payout, BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS)],
      });
      setBusy("Setting aside");
      const receipt = await clients.uni.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      const [o] = parseEventLogs({ abi: standingAbi, eventName: "StandingOpened", logs: receipt.logs });
      const made: Order = { id: o!.args.standingId, tx: hash, amount: amount!.toString(), line: line!.toString(), recipient: recipient!, asEth, lasnaFrom: lasnaFrom.toString() };
      setOrder(made);
      setReady(false);
      setOutcome(undefined);
      save(account!, made);
    } catch (e) {
      setError(rejected(e) ? "You declined it in your wallet. Nothing was sent." : e instanceof Error ? e.message.split("\n")[0]! : String(e));
    } finally {
      setBusy(null);
    }
  };

  const connected = wallet.status === "connected";
  const shownAmount = order ? formatUsdc(BigInt(order.amount)) : amountOk ? formatUsdc(amount!) : "The";
  const shownLine = order ? dollars(BigInt(order.line)) : lineOk ? dollars(line!) : "your line";
  const payee = order?.recipient ?? recipient;
  const who = !payee ? "the address you give" : account && payee.toLowerCase() === account.toLowerCase() ? "you" : shortHash(payee);
  const shownAsEth = order ? order.asEth : asEth;
  const step = !order ? 1 : outcome ? 3 : 2;

  const stops: Stop[] = outcome
    ? [
        { lane: "base", at: 10, text: `A trade on Uniswap takes ETH to ${dollars(outcome.price)}, under ${shownLine}.`, tx: { chain: "base", tx: outcome.trade }, link: "Trade" },
        { lane: "rn", at: 50, text: "Reactive Network sees it and says pay.", tx: { chain: "lasna", tx: outcome.decided }, link: "Decision" },
        {
          lane: "base",
          at: 90,
          text: outcome.eth !== undefined ? `${who === "you" ? "You are" : `${who} is`} paid ${eth(outcome.eth)} on Base, swapped on Uniswap on arrival,` : `${who === "you" ? "You are" : `${who} is`} paid ${formatUsdc(outcome.usdc ?? 0n)} USDC on Base,`,
          time: `${(outcome.blocks * 0.2).toFixed(1)} s after the trade.`,
          tx: { chain: "base", tx: outcome.paid },
          link: "Payment",
        },
      ]
    : [];

  return (
    <div className={t.demo}>
      <ol className={t.steps}>
        <li data-done={step > 1} data-current={step === 1}>
          <h4>Set money aside</h4>
          <p>Your USDC waits on Unichain. EventTrigger, on Reactive Network, reads every trade on the Uniswap pool and pays the moment one takes ETH under your line.</p>
          <dl className={`${w.facts} ${t.rule}`}>
            <dt>When ETH on Uniswap goes under {shownLine}</dt>
            <dd>
              {shownAmount} USDC paid to {who} on Base Sepolia{shownAsEth ? ", arriving as ETH" : ""}
              <small>{shownAsEth ? "Swapped on the same Uniswap pool in the payment's transaction; if that would give under 90% of the ETH it buys at your line, you get the USDC" : "less the route fee"}</small>
            </dd>
            <dt>Until then</dt>
            <dd>
              Held in the vault on Unichain. Locked for an hour; after that you can cancel and take it back
              <small>The pool is our own native ETH/USDC pool on Uniswap v4&rsquo;s PoolManager on Base Sepolia</small>
            </dd>
          </dl>
          {!order ? (
            <div className={t.form}>
              <div className={t.row}>
                <label className={w.field}>
                  <span className={w.label}>When ETH on Uniswap goes under</span>
                  <span className={w.input}>
                    <span>$</span>
                    <input inputMode="decimal" autoComplete="off" spellCheck={false} value={lineText} onChange={(e) => setLineText(e.target.value)} disabled={!!busy} />
                  </span>
                </label>
                <label className={w.field}>
                  <span className={w.label}>Amount</span>
                  <span className={w.input}>
                    <input inputMode="decimal" autoComplete="off" spellCheck={false} value={amountText} onChange={(e) => setAmountText(e.target.value)} disabled={!!busy} />
                    <span>USDC</span>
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
                <div className={w.field}>
                  <span className={w.label}>It arrives as</span>
                  <div className={w.segmented} role="group" aria-label="It arrives as">
                    {[true, false].map((v) => (
                      <button key={String(v)} type="button" aria-pressed={asEth === v} onClick={() => setAsEth(v)} disabled={!!busy}>
                        {v ? "ETH" : "USDC"}
                      </button>
                    ))}
                  </div>
                </div>
                {connected ? (
                  <button type="button" className={`${w.primary} ${w.ink}`} onClick={() => void setAside()} disabled={!!busy || !!blocked || !amountOk || !lineOk || !recipient}>
                    {busy ?? "Set aside"}
                  </button>
                ) : (
                  <ConnectButton className={`${w.primary} ${w.ink}`} />
                )}
              </div>
              {line !== undefined && price !== undefined && line >= price ? <p className={w.wait}>Set the line under the price now, {dollars(price)}.</p> : null}
              {blocked ? <p className={w.wait}>{blocked}</p> : null}
            </div>
          ) : (
            <p className={t.done}>
              {shownAmount} USDC{" "}
              <a href={`${LEGS.uni.explorer}/tx/${order.tx}`} target="_blank" rel="noreferrer">
                set aside on Unichain <External size={14} />
              </a>
            </p>
          )}
        </li>
        <li data-done={step > 2} data-current={step === 2}>
          <h4>ETH dips</h4>
          <p>Nobody signs anything now. The first trade on the pool that takes ETH under your line pays.</p>
          {step === 2 ? (
            <p className={ready ? t.live : w.wait} role="status">
              {!ready
                ? "Unichain is confirming the money you set aside, about a minute."
                : `Listening. ETH on Uniswap is ${price !== undefined ? dollars(price) : "…"}; under ${shownLine} pays.`}
            </p>
          ) : null}
          {order && shownAsEth && balance !== undefined ? (
            <p className={t.balance} role="status">
              {who === "you" ? "Your wallet" : `${who}'s wallet`} on Base: {start !== undefined && balance > start ? `${eth(start)} → ` : ""}
              {eth(balance)}
              {start !== undefined && balance > start ? <span className={t.gain}>+{eth(balance - start)}</span> : null}
            </p>
          ) : null}
        </li>
      </ol>
      {error ? (
        <p className={w.problem} role="alert">
          {error}
        </p>
      ) : null}
      {outcome && order ? (
        <div className={`${w.strip} ${t.relay}`}>
          <Relay
            only={["base", "rn", "uni"]}
            label={`A trade on Uniswap took ETH under ${shownLine}, and ${shownAmount} USDC held on Unichain was paid on Base${outcome.eth !== undefined ? ` as ${eth(outcome.eth)}` : ""}.`}
            notes={{ uni: `${shownAmount} USDC held` }}
            stops={stops}
          />
        </div>
      ) : null}
      {outcome ? (
        <button
          type="button"
          className={`${w.secondary} ${t.again}`}
          onClick={() => {
            setOrder(undefined);
            setReady(false);
            setOutcome(undefined);
            setLineText("");
          }}
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}
