# Clearline

[![ci](https://github.com/jerrymusaga/clearline/actions/workflows/ci.yml/badge.svg)](https://github.com/jerrymusaga/clearline/actions/workflows/ci.yml)

**If it happens there, it's paid here, about a second later.**

- ETH dips on Uniswap on Base. 1.4 s later, USDC held on Unichain is paid on Base and arrives as ETH,
  swapped on Uniswap in the payment's own transaction.
- A borrow puts a Morpho loan on Base under its line. A second later, the borrower's USDC on Unichain has
  repaid it.
- You send USDC on Unichain, 50 cents or 1,370 dollars. A second later, it is paid on Base.

A contract on Reactive Network sees the event and decides, and in that same transaction asks the other
chain to pay. Clearline's vault there pays from its pool in its next block. Nobody acts in between: no
relayer, no bot, no claim. A bot doing the same job is slower: [measured](#why-it-needs-reactive-omni)
on the same route, a keeper polling every second took a median 2 s where Clearline takes 1 s.

**Try it in ten seconds, no wallet:** press *Send one for me* on
[useclearline.vercel.app](https://useclearline.vercel.app). A server sends 0.50 USDC between Base
Sepolia and Unichain Sepolia from a demo wallet, and your browser times it from the chains. With a
wallet, [Send](https://useclearline.vercel.app/send), [Pay when](https://useclearline.vercel.app/when) and
[Rescue](https://useclearline.vercel.app/rescue) do the same with your own money.

Built for the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon/detail), track **Every Second Counts**.
Judges: [JUDGES.md](JUDGES.md) has the contracts, one full loop to follow on the explorers, every
recorded flow, and a linked run for each row of the latency table.

## Latency, measured across the full loop

Every time runs from the block of the event to the block of the payment. Where both are on Base it is
counted in Base Sepolia's 200 ms blocks; across chains it runs from one chain's block timestamp to the
other's, in whole seconds. Amounts are varied by the harness, from 50 cents to over 1,800 USDC, and recorded
with each run.

<!-- measured:start -->
| When | Paid | Runs | Median | Range | Clock |
|---|---|---|---|---|---|
| USDC is sent on Unichain | on Base, from its pool | 439 | **1 s** | 0 s to 2 s | Unichain block to Base block |
| USDC is sent on Base | on Unichain, from its pool | 478 | **2 s** | 1 s to 5 s | Base block to Unichain block |
| A borrow puts a Morpho loan under its line | repaid on Base from USDC on Unichain | 25 | **1.0 s** | 0.6 s to 2.0 s | Base blocks (200 ms) |
| A market on Base resolves | on Base, from an escrow on Unichain | 44 | **1.2 s** | 0.6 s to 2.6 s | Base blocks (200 ms) |
| Chainlink's ETH/USD crosses a line | on Base, from an escrow on Unichain | 7 | **1.2 s** | 0.8 s to 1.8 s | Base blocks (200 ms) |
| A Uniswap v4 trade takes ETH under a line | on Base as ETH, swapped on arrival | 24 | **1.4 s** | 0.6 s to 2.4 s | Base blocks (200 ms) |
| A market resolves on Ethereum Sepolia | on Base, from an escrow on Unichain | 11 | **2 s** | 1 s to 3 s | Ethereum block to Base block |
| Clearline pays someone on Base | the next payment, on Unichain, from an escrow on Base | 26 | **3 s** | 2 s to 6 s | Base block to Unichain block |
| USDC lands in a short pool while an LP waits | the LP, on that chain | 12 | **2 s** | 2 s to 3 s | Unichain blocks (1 s) |
| A transfer is paid out | its escrow settles into the origin's pool | 100 | **2 s** | 0 s to 3 s | payout block to settlement block |

**Size does not change the time.** 11 transfers of 1,106 to 1,381 USDC were paid in 1 s to Base and 1 to 3 s to Unichain, within the same ranges as the rest.

**Over 1,500 USDC,** a transfer waits on purpose. The hub holds it 60 s, long enough for a rollback of the deposit on the sending chain to show, checks the deposit is still there, and pays about 10 s later (6 runs, 65 to 72 s in all). Up to 1,500 USDC, the pool takes that risk and pays at once.

**Reliability:** the hub has sent 2,321 callbacks for 1,154 orders on these contracts. None needed a second try, and every order ended: paid and settled, or refunded in full (`npm run callbacks`).
<!-- measured:end -->

To check a row by hand, [JUDGES.md](JUDGES.md#check-one-run-per-row) links its median run and its
fastest, each transaction on its explorer. Every run is recorded in [`harness/results/`](harness/results/)
with its transactions on all three chains, [docs/LATENCY.md](docs/LATENCY.md) has the method, and
[Reproduce every number](#reproduce-every-number) gives the command behind each row.

## Why it needs Reactive Omni

Each payment is one loop with three steps:

1. **The event lands in a block:** 200 ms on Base Sepolia, 1 s on Unichain Sepolia.
2. **A reactive contract on Lasna sees it and decides, in Lasna's next block** (about 1 s, final at once).
   In that same transaction, Clearline's hub requests the payment.
3. **The destination vault pays from its pool in its next block.**

So the floor is one Reactive block plus one destination block, and that is what the table measures. Two
properties of Omni carry the design:

- **About one-second blocks.** The decision costs one second. On pre-Omni Reactive, at about 7 s a block,
  the same loop would take 7 to 8 s or more (arithmetic, not a measurement).
- **Instant finality.** A decision on Lasna cannot be reorganized away, so the hub pays the moment it
  decides. Only the origin chain's own finality needs care: small orders are paid at once from a
  rate-limited allowance, and larger ones wait until the origin confirms the deposit (see
  [docs/SECURITY.md](docs/SECURITY.md)).

Without Reactive, the same job needs someone off-chain to notice the event and act:

| Approach | Who acts on the destination | Time to funds |
|---|---|---|
| Intent bridges (Across, etc.) | a solver fronting its own inventory, repaid later through an optimistic settlement layer | seconds for the user; the solver is repaid 30 to 61 minutes later: the next bundle (one every ~31 min), then a 30-minute challenge window, [read from Across's HubPool on mainnet](harness/src/across.ts) |
| CCTP Fast Transfer | Circle's attestation service, then someone submits the mint | [about 8 s to attest from Base or Unichain](https://developers.circle.com/cctp/required-block-confirmations), then the mint |
| **Clearline** | **the hub contract on Reactive Network** | **one Reactive block plus one destination block** |

The off-chain way to do this job is a keeper: a program that polls the origin chain for a deposit and
pays the sender on the other chain from its own wallet. We ran one, [`harness/src/keeper.ts`](harness/src/keeper.ts),
on the same chains, the same public RPCs and the same clock (deposit block to payout block), with the
deposit found only in the chain's logs:

<!-- keeper:start -->
| USDC sent | Clearline: no server | A keeper polling every second | A keeper polling every 250 ms |
|---|---|---|---|
| on Unichain, paid on Base | **1 s** (439 runs, 0 s to 2 s) | **2 s** (40 runs, 2 s to 3 s) on publicnode's; **5 s** (40 runs, 4 s to 39 s) on the chains' own RPCs | **3 s** (30 runs, 2 s to 4 s) |
| on Base, paid on Unichain | **2 s** (478 runs, 1 s to 5 s) | **4 s** (36 runs, 3 s to 5 s) | **3 s** (30 runs, 3 s to 4 s) |
<!-- keeper:end -->

Polling four times as often did not close the gap. A keeper's time goes to the RPC serving the new
block's logs and to its own transaction waiting for a block; Reactive sees the event itself, and the
payment request leaves in the same Lasna transaction. With Clearline there is no keeper to run, fund or
trust.

## How it works

```
 Base Sepolia                     Reactive Lasna                      Unichain Sepolia
 ────────────                     ──────────────                      ────────────────
 an event ──────────────────────► a reactive contract decides
 (a deposit, a borrow, a price,     └─ ClearlineHub.release / payout
  a trade, a result, a payment)        └─ requestCallback ──────────► ClearlineSpoke pays from its pool
                                                                       (and can call the recipient)
 escrow settles into the pool ◄── requestCallback ◄── Delivered ──────┘
```

Three building blocks:

1. **Transfer.** `open` on either chain; the other chain pays from its pool. Larger orders wait for the
   origin to confirm the deposit; any order the pool holds back can be filled by a solver through an
   [ERC-7683](https://eips.ethereum.org/EIPS/eip-7683) resolver.
2. **Standing order.** USDC escrowed on one chain and released to the other by a condition contract on
   Reactive Network. It can call the recipient on arrival (a Morpho repayment, a Uniswap swap) and lock
   against early cancels. Write your own condition ([docs/CONDITIONS.md](docs/CONDITIONS.md)), or name
   [`EventTrigger`](docs/EVENT-TRIGGER.md) with a rule and write no contract at all.
3. **Liquidity.** One pool across both chains, held as shares on the hub. Fees follow the pool's balance
   between the chains, and a withdrawal the chain cannot cover yet waits in line and is paid the moment
   USDC lands there.

Send, Pay when, Rescue and Pool on the site are these blocks in use.

**Build on it.** [docs/BUILD.md](docs/BUILD.md) has four recipes, from no code to your own reactive
contract, each a file CI checks: pay when an event happens (a rule for `EventTrigger`), send USDC across
chains, act when the money arrives (`onClearlinePayout`), and decide with your own condition
(`IClearlineCondition`). [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) follows one payment contract by
contract, and [docs/README.md](docs/README.md) maps every doc by question.

[![Clearline's home page: a payment made on Base 1.2 s after Chainlink's ETH/USD crossed its line, with Reactive Network deciding in the middle lane](web/src/app/opengraph-image.png)](https://useclearline.vercel.app)

## What Reactive made possible

- **Reactive contracts compose.** A condition contract releases money by calling `ClearlineHub.release`
  from inside its own `react()`, and the payout callback leaves in that same Lasna transaction. Rescue,
  `EventTrigger` and anyone's own condition work this way: [`ScheduledPayout`](src/examples/ScheduledPayout.sol)
  is a whole one, and [docs/CONDITIONS.md](docs/CONDITIONS.md) is the guide.
- **One set of books for two chains.** The hub tracks free, committed and reserved liquidity, LP shares
  and shortfalls on Base and Unichain at once. No contract on either chain can see both; that is what lets it
  price routes by scarcity and pay a waiting LP the moment USDC lands.
- **Listening that follows risk.** The Rescue guard hears every price update only while a loan is near its
  line, and a slow cron otherwise: 0.31 lREACT a day at rest against 5.3 when it followed everything,
  about 17 times less, with a borrow still waking it at once.
- **The event can be anywhere Reactive watches.** A rule can name a contract on a third chain, or one of
  Clearline's own payouts, so one payment can set off the next.

## What the rail does

- **Instant path.** An order within the destination's instant allowance is paid on the destination in
  the next Reactive block. The escrow is then released into the pool on the origin.
- **Finality-delayed path.** Orders above the allowance wait `finalityDelay`, then the hub asks the
  origin whether the escrow is still there and pays only if it is. The allowance is a token bucket per
  destination (`setBudget`): it caps how much the pool can lose if an origin deposit is reorganized away
  after being paid. This is the same trade Circle makes with its Fast Transfer Allowance, but owned
  by LPs, on-chain and rate-limited. See [docs/SECURITY.md](docs/SECURITY.md).
- **Queue.** If the destination is short of liquidity, the payout waits in a FIFO queue and is paid the
  moment liquidity returns (an LP deposit, or the settlement of an order going the other way).
- **Expiry and refund.** Every order has a deadline. The destination never pays after it; an unpaid
  order is expired there and refunded in full on the origin. The destination is the single place that
  decides paid vs expired, so an order can never be both.
- **Self-healing.** A cron subscription, active only while something is in flight, re-sends any callback
  that was not acknowledged, releases delayed orders, expires late ones and nudges queued payouts. Every
  callback is idempotent.
- **A hub that goes quiet catches up.** Reactive Network delivers nothing to a contract in debt, and does
  not deliver what it missed once the debt is paid. Every spoke event but two answers a hub callback, so
  the hub hears it again by asking again. The two that start something, a new order and a new LP deposit,
  can be emitted again by anyone (`announce`, `announceDeposit`); the hub ignores an order it already
  tracks, credits a deposit once, and keeps its books exact in whatever order things arrive.
- **Send without a signed permit.** The vault takes a plain approval plus `openAtLeast`, which bounds the
  fee the sender accepts; `openWithPermit` (EIP-2612) does it in one transaction. The site uses the
  approval: wallets' security checks flag a token-permit signature on an unfamiliar site as a drainer.
- **Fees that follow inventory.** The hub knows each chain's free liquidity, so it prices each route by how
  scarce its destination is: five tiers, from 1 bps when the destination holds far more than its share to
  40 bps when it is nearly empty. It requotes on the order that moves the balance, before that order is
  even paid, and only once the ratio is 5% past a tier boundary so a pool sitting on a boundary does not
  pay for a callback per order. `openAtLeast` lets a user bound the fee they accept.
- **A reorg turns instant mode off.** If the origin has no escrow for an order the destination already
  paid, the origin spoke reports it instead of reverting. The hub writes the loss off across all shares at
  once and makes every further order from that chain wait `finalityDelay` until the owner resumes it.
- **Open to solvers, repaid in seconds.** `fill(order, repayTo)` on the destination lets anyone pay an
  order the pool has not paid yet and name where to be repaid. The destination stays the one place that
  decides paid vs expired, so once a fill lands the escrow can only go to that solver. The hub reacts to
  the fill and has the origin release the escrow, fee included. No bundle, no challenge period, no claim
  transaction.
- **ERC-7683 resolver.** [`ClearlineResolver`](src/erc7683/ClearlineResolver.sol) implements the current
  resolver draft of the standard: `resolve(payload)` returns the fill as a `Call` step with what it
  spends, its deadline and its revert policy, the repayment as an `ERC20` payment with an
  `estimatedDelaySeconds` of 15, and the two things it cannot check from the destination as named
  assumptions. The payload is the data of the origin's `OrderOpened` log. [`harness/src/solver.ts`](harness/src/solver.ts)
  is a solver that knows only the resolver's address and fills orders with it.
- **Liquidity providers.** Every instant payout comes from LPs. See below.

## Liquidity providers

LPs deposit USDC on either chain and hold shares on the hub, the only contract that sees the pool on
both chains at once.

- **Earn.** Every transfer pays its route fee into the pool (1 to 40 bps, by how scarce the destination
  is), and so does every LP withdrawal. The share price rises with it.
- **Deposit.** A deposit can pay transfers on its chain at once. It becomes shares once its chain
  confirms it, about 60 s later, priced before the deposit, so an LP who joins late cannot take fees
  earned before they joined.
- **Withdraw on either chain.** A withdrawal pays the fee a transfer into that chain is quoted, so moving
  money between chains through the pool always costs what a transfer costs. The LP sets the most they
  accept (`requestWithdrawal(shares, maxFeeBps)`); above it, the shares come back. The last LP out pays
  nothing.
- **A line, not a refusal.** If the chain's free liquidity cannot cover a withdrawal, it waits in that
  chain's line, first come, first served. It is paid by the reaction that frees the liquidity, whether
  an LP deposit or a transfer's escrow settling there. Transfers come first, and liquidity promised to
  orders in flight is never paid to an LP. A waiting LP can cancel and get the shares back.

## Standing orders and Rescue

A standing order is USDC escrowed in the vault on its origin chain. It names one condition contract on
Reactive Network, the only contract that can release it, and a recipient on the other chain.

```
 Base Sepolia                       Reactive Lasna                         Unichain Sepolia
 ────────────                       ──────────────                         ────────────────
                                    ClearlineHub ◄─── StandingOpened ───── openStanding(reserve)
                                      └─ RescueGuard.onArmed()
 Morpho Borrow / ETH/USD ─────────► RescueGuard.react(): under the line?
                                      └─ ClearlineHub.release()  (same transaction)
 deliverWithData() ◄─── requestCallback
 RescueReceiver repays the loan
 Delivered ───────────────────────► ClearlineHub ─── requestCallback ────► settleRelease()
```

- **Open.** The owner calls `openStanding(dstChainId, recipient, amount, condition, conditionData, payoutData, lockedUntil)`
  on the origin vault. The hub starts tracking it and calls the condition's `onArmed`. Before `lockedUntil`
  the owner cannot cancel, so a recipient can count on the escrow until a result is in.
- **Release.** From inside its own `react()`, the condition calls `hub.release(standingId, amount)`, and
  the payout callback goes out in that same Lasna transaction. A release is allowed once the origin has
  confirmed the escrow (`finalityDelay` after arming), so it needs no instant allowance. Each part
  travels as an order solvers cannot fill.
- **Pay and call.** With payout data, the destination vault pays the recipient and then calls
  `onClearlinePayout(orderId, amount, data)` with up to 300,000 gas; the payment stands even if that call
  reverts. A part the destination cannot pay within 5 minutes returns to the order.
- **Cancel or refund.** The owner calls `cancelStanding` once the lock has passed, or the condition ends the
  order itself with `hub.refundRest(standingId)`. Either way, whatever was never released is refunded.

**EventTrigger** ([src/conditions/EventTrigger.sol](src/conditions/EventTrigger.sol)) is a condition any
standing order can name, so paying on an event takes no contract of your own: the rule in `conditionData`
says which contract's event to wait for and one value in it to test. If the test passes, the whole order
is paid; if it fails, the order waits for the next event or is refunded. Rules, limits and what it trusts:
[docs/EVENT-TRIGGER.md](docs/EVENT-TRIGGER.md).

**Rescue** ([src/rescue/](src/rescue/)) is the first condition. `RescueGuard` keeps its own copy of a Morpho
Blue market from the market's events, and of Chainlink's ETH/USD, and computes each protected loan's health
the way Morpho does. When a loan falls under its owner's line, it releases what brings the loan back to its
target, gross of Clearline's fee, and `RescueReceiver` on Base repays the loan inside the payout's
transaction. The market is WETH/USDC on Morpho Blue's own Base Sepolia deployment, at an 86% LLTV, priced by
an oracle from Morpho's factory on Chainlink ETH/USD.

A rescue on the v6 contracts, one of the 25 in the benchmarks:

| Step | Chain | Transaction |
|---|---|---|
| A Morpho borrow of 3.339053 USDC took the loan's health from 1.700 to under its 1.30 line | Base Sepolia | [`0xabdb7a13…7293`](https://sepolia.basescan.org/tx/0xabdb7a13d6b330a392a743f826c1c8d745286a7b1f9f331dcc9de526ed1d7293) |
| The guard reacts and the hub releases, in one transaction | Reactive Lasna | [`0x16ebf319…59fd`](https://lasna.reactscan.net/tx/0x16ebf319ed6b5005a5be0b9f1f9cc630b3a5f9b7e89c98ec653fc8f1090f59fd) |
| 5 Base blocks (1.0 s) after the borrow, the receiver repays 1.600332 USDC | Base Sepolia | [`0xe3d7f795…ea34`](https://sepolia.basescan.org/tx/0xe3d7f79572e41ae40ece3e86ca77d3c7880561ad143fc8ccce0816e6e574ea34) |
| The released part settles from the reserve on Unichain | Unichain Sepolia | [`0x7e35d3ae…9681`](https://sepolia.uniscan.xyz/tx/0x7e35d3ae329fb7808402981ff92ab562d0d371e20826ceebb20da1406ba89681) |

The 25: median 1.0 s, fastest 0.6 s, slowest 2.0 s ([the first ten](harness/results/rescue-testnet.json),
[fifteen more, each borrow a different size](harness/results/benchmark-rescue-varied-testnet.json)).
Earlier deployments' rescues are archived under `harness/results/deployed-v5/` and `deployed-v4/`.

**What watching costs.** Every event a reactive contract hears is a reaction it pays for. The first guard
reacted to every ETH/USD update, 195 in 13.5 hours at 0.0145 lREACT each, and ran out: 5.3 lREACT a day.
The guard now follows every update only while a loan is within 10% of its line, looks at the price about
every 18 minutes (Cron1000) within 25%, and about every 3 hours (Cron10000) further away. A borrow or a
collateral withdrawal wakes it at once. Over its first 20 hours resting it spent 0.258 lREACT, about 0.31 a
day. [Reactive MCP](https://mcp.rnk.dev)'s `get_rc_health` reads the first guard
(`0x72E3FC00fC682D4ce652523A9582De70A01f6EEc`) as IN_DEBT_BLOCKED and the current one as HEALTHY.

## How the reactive contract is used

`ClearlineHub` ([src/ClearlineHub.sol](src/ClearlineHub.sol)) runs on Lasna and does all of the cross-chain work:

| Reactive feature | Where |
|---|---|
| Subscriptions to every event of each spoke, added at registration (`SYSTEM.subscribe`, topic wildcard) | `registerSpoke` |
| Per-order state machine driven by logs from two chains | `react` → `_onOpened`, `_onDelivered`, `_onQueued`, `_onExpired`, `_onSettled`, `_onRefunded` |
| Callbacks to both chains (`requestCallbackV_1_0`) | `_advance`, `_nudge`, LP payouts |
| Cron subscribed only while orders are live, unsubscribed when idle (ticks are billed even when idle) | `_ensureCron`, `_stopCron`, `_sweep` |
| Cross-chain state no single chain has: inventory, commitments, LP shares | LP ledger, `available()` |
| Checking the origin before paying against it: after `finalityDelay` the hub asks the origin spoke to confirm a held order's escrow, a standing order's reserve or an LP deposit, and acts on the answer | `_askToConfirm`, `_onOrderConfirmed`, `_onStandingConfirmed`, `_onDepositConfirmed` |
| LP withdrawals that wait in a line per chain and are approved by whichever reaction frees liquidity there | `_onWithdrawalRequested`, `_serveWaiting` |
| Pricing from that state: requotes a route when its destination changes inventory tier | `_reprice`, `_requote` |
| Reacting to evidence of an origin reorg: write-off and halt of instant delivery | `_onSettleRejected` |
| Settlement for third-party fills: sees a solver's fill on one chain, releases its escrow on the other | `_onDelivered`, `_advance` |
| Debt handling: public `coverDebt()` on hub and spokes, so anyone can restart a stalled contract | both contracts |
| Catching up after missed events: repeated orders ignored, deposits credited once, payouts reported before their funding carried as a shortfall | `_onOpened`, `_onLiquidityDeposited`, `inventoryShortfall` |
| One reactive contract calling another inside its `react()`: a condition releases a standing order, and the payout callback leaves in that same transaction | `release` (hub), `RescueGuard._start` |
| Telling a condition contract about its order (armed, confirmed, a part closed, disarmed), each call capped at 250,000 gas | `_notify` |
| Subscriptions that follow the state: the guard listens to every price only near a line, and to a cron otherwise | `RescueGuard._watch`, `_rest` |

Spokes ([src/ClearlineSpoke.sol](src/ClearlineSpoke.sol)) accept callbacks only from their chain's
callback proxy (`onlyServiceProvider`) and only when the injected sender is the hub (`onlyCallbackSender`).

## Where it breaks

What Clearline cannot do, or does slowly, each with the run that shows it:

- **An empty pool means waiting.** A payout the destination cannot cover waits in line and is paid when
  USDC arrives, or refunded in full on the origin after its deadline. Both are recorded flows in
  [JUDGES.md](JUDGES.md#5-every-flow-on-chain). The time in the table assumes the pool can pay.
- **Over the instant allowance, a transfer waits for the origin.** An instant payment is made before
  the origin chain is final, so each pool has an allowance: what it will pay before the deposit is
  settled. It is an owner setting sized to the pools (`setBudget`): on these testnet pools it is 1,500 USDC
  at once, refilling at 5 USDC a second; a deeper pool can take more.
  Over it, the hub holds the payment for 60 s (`setTiming`), checks that the deposit is still on the
  origin, and pays (the line under the latency table). The allowance bounds what a reorg on Base or
  Unichain could cost the pool.
- **A hub out of funds hears nothing.** Reactive Network delivers no events to a contract in debt, and
  does not deliver them later. Orders opened meanwhile sit safely in escrow until announced again; the
  hub then pays them. We hit this twice; [docs/REACTIVE-NOTES.md](docs/REACTIVE-NOTES.md) has the
  incidents and the guards we added.
- **A rule waits for its event.** Chainlink's ETH/USD on Base Sepolia normally updates about every two
  minutes, and once stood still for over ten. A price rule pays on the first update past its line, not
  before. It is also why the Chainlink row has few runs: when the price crosses while Lasna is still
  confirming a new escrow (1 to 3 minutes), the order is paid, but there is no clean start to time it
  from, so the harness leaves it out.
- **"Someone is paid" counts every Clearline payment to that address**, from anyone, and only payments
  made through Clearline: plain token transfers do not set it off.
- **One `EventTrigger` filter holds at most eight orders**, so one event can settle eight orders in a
  single reaction under Reactive's 900k gas cap; more orders need more filters.
- **Cross-chain times are in whole seconds.** Each chain's block timestamps have one-second resolution
  (Base's blocks are counted at 200 ms when both ends are on Base), and Lasna's clock runs about a
  second off the L2s, so no time is quoted for a single leg.
- **USDC only, on two testnets, unaudited.** Trust assumptions and owner powers are in
  [docs/SECURITY.md](docs/SECURITY.md).

## Repository

```
src/
  ClearlineHub.sol           reactive contract (Lasna): react(), orders, standing orders, LP ledger, sweep
  ClearlineHubModule.sol     the hub's owner functions and reads, run by the hub with delegatecall
  ClearlineHubBase.sol       state and helpers both share
  ClearlineSpoke.sol         vault + escrow + payout queue (Base Sepolia, Unichain Sepolia)
  erc7683/                   ClearlineResolver, the ERC's interfaces, ERC-7930 addresses
  rescue/                    RescueGuard (a standing-order condition), RescueReceiver, Morpho and Chainlink interfaces
  conditions/EventTrigger.sol   a condition anyone can name: pay or refund on one event, by a rule
  examples/ScheduledPayout.sol  a minimal condition: pays a standing order out in parts on a schedule
  examples/DemoMarket.sol    a testnet market whose results EventTrigger demos act on
  receivers/SwapOnArrival.sol   swaps a payout into ETH on Uniswap v4 as it lands, or passes the USDC on
  interfaces/                IClearlineHub, IClearlineSpoke, IClearlineCondition, IClearlineRecipient
  libraries/OrderLib.sol     the order, the standing order and their ids
test/
  recipes/                   the BUILD.md recipe contracts, with their tests
  utils/ReactiveSim.sol      simulated Reactive Network: subscriptions, react() under the 900k gas cap,
                             callback proxies with gas limits and sender injection, cron, dropped callbacks
  Clearline.e2e.t.sol        end-to-end flows, failure cases, security, fuzzing
  ClearlineUnit.t.sol        validation, admin and access control
  ClearlineFees.t.sol        inventory pricing: tiers, hysteresis, stale quotes, minimum output
  ClearlineSolver.t.sol      solver fills: held, queued and racing orders, reorgs, repayment
  ClearlineResolver.t.sol    the resolved order, and a fill built from nothing but it
  ClearlineRecovery.t.sol    a hub in debt, lost events, announcing orders and deposits again
  ClearlineStanding.t.sol    standing orders: release, pay and call, parts returned, locks, cancel and refund
  EventTrigger.t.sol         rules, pay or refund, filters, the gas of the busiest reaction, retries
  Rescue.t.sol               Rescue end to end against Morpho and Chainlink stand-ins: rescues, a crash
                             under 16 loans, the guard's three speeds
  ScheduledPayout.t.sol      the example condition: one part per period, cancel and refund the rest
  SwapOnArrival.t.sol        paid as ETH; paid as USDC when the minimum is missed or ETH is refused
  invariant/                 random multi-chain traffic with safety and liveness invariants
script/
  setup.sh                   installs the pinned Solidity libraries into lib/ (run once after cloning)
  Deploy.s.sol               DeployHub, DeploySpoke, DeployResolver, ConfigureHub
  deploy.sh                  full testnet deploy, resumable from a failed step
  DeployRescue.s.sol         the guard on Lasna; Morpho's oracle, a market and the receiver on Base
  deploy-rescue.sh           Rescue on top of a deployment
  DeployConditions.s.sol     EventTrigger and the ScheduledPayout example on Lasna
  DeploySwapOnArrival.s.sol  the Uniswap v4 receiver on Base
  Local.s.sol                the same contracts on the local devnet
  verify.sh                  Sourcify verification of every deployed contract
web/                         the web app: landing page, Send, Pay when, Rescue, Pool, Proof, Build (Next.js)
harness/                     TypeScript: local devnet, relayer stand-in, seeding, latency harness,
                             event benchmarks (trigger, rescue-bench, bench-all.sh, bench-big.sh,
                             bench-price.sh), a polling keeper to compare against (keeper), traffic
                             bot, flow recorder (paths), an ERC-7683 solver, recipes, JUDGES.md /
                             write-up generator
docs/                        BUILD.md (four recipes), ARCHITECTURE.md, LATENCY.md, SECURITY.md,
                             CONDITIONS.md (writing a condition), EVENT-TRIGGER.md, REACTIVE-NOTES.md
                             (what running on Lasna taught us), SUBMISSION.md (generated)
JUDGES.md                    generated: contracts, every flow with tx links, latency, fee requotes
.github/workflows/ci.yml     fmt, build, tests, deep invariants, harness and web typecheck, web build
```

## Build and test

You need [Foundry](https://getfoundry.sh) (we use forge 1.4.4; it fetches solc 0.8.29 itself) and
Node 22 for the harness and the web app.

```bash
git clone https://github.com/jerrymusaga/clearline && cd clearline
./script/setup.sh            # pinned libraries into lib/: forge-std 1.17.0, OpenZeppelin 5.4.0, reactive-lib-omni
forge build
forge test                   # 208 tests: e2e, unit, fuzz, invariants, standing orders, Rescue, EventTrigger
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=64 forge test --mc ClearlineInvariantTest
```

The tests run every contract against `test/utils/ReactiveSim.sol`, a simulated Reactive Network:
subscriptions, `react()` under the 900k gas cap, callback proxies that inject the sender, cron, and
callbacks that never arrive. The invariant suite drives random orders, deposits, withdrawals, solver
fills, dropped callbacks, lost events, a hub that goes into debt, and time jumps across both chains, and
checks after every call that each spoke's token balance equals its books, that no order is both paid and
refunded, and that no token is created. After each run it pays the hub's debt, announces again whatever
is still in escrow, lets the network go quiet, and checks that every order resolved and the hub's ledger
matches both spokes exactly.

Five of them, in `SwapOnArrival.t.sol`, fork Base Sepolia to swap in Uniswap v4's real PoolManager; they
run when `BASE_SEPOLIA_RPC` is set (`.env` sets it) and pass trivially without it.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the same on every push, plus
`forge fmt --check`, a typecheck of the harness and the web app, and a production build of the web app.

## Run it locally (no faucets)

Three anvil chains with the real chain IDs and block times (Lasna 1 s, Base Sepolia 200 ms, Unichain
Sepolia 1 s), the contracts deployed by the real deploy scripts, and a relayer that stands in for
Reactive Network:

```bash
cd harness && npm install
npm run localnet                      # terminal 1: chains + deploy + relayer
npm run seed                          # terminal 2: mint test USDC, add liquidity on both chains
npm run latency -- --count 20         # open orders both ways and time every leg
npm run latency -- --direction base-uni --count 2 --burst 5
npm run latency -- --direction uni-base --count 1 --amount 600 --timeout 150   # over the allowance: held path
```

The local relayer is an approximation for development. **The numbers that count come from testnet.**

## Run the web app

```bash
cd web && npm install
npm run dev                  # http://localhost:3000, against the testnet contracts in deployments/
```

The app reads all three chains from the browser through their public RPCs, so it needs no server for
watching; sending uses your browser wallet. Addresses and the recorded runs come from
`src/data/recorded.json`, which `npm run data` rebuilds from `deployments/` and `harness/results/`. The
landing page's no-wallet demo sends from a separate funded wallet whose key the server reads from
`DEMO_PRIVATE_KEY` in `web/.env.local` (never the deploy key). Pointing the app at the local devnet, and
the end-to-end script that sends through the page, are in [web/README.md](web/README.md).

## Deploy to testnet

1. `cp .env.example .env` and set `PRIVATE_KEY` (a fresh testnet key). The rest is filled in: public
   RPCs, Circle's testnet USDC and Reactive's callback proxies on both chains. The commented hub settings
   (finality delay, retries, allowance, fee schedule) are optional.
2. Fund the deployer:
   - **lREACT on Lasna:** from the deployer itself, send ETH to the faucet contract on Ethereum Sepolia
     `0x9b9BB25f1A81078C544C829c5EB7822d747Cf434` or on Base Sepolia `0x2afaFD298b23b62760711756088F75B7409f5967`
     (1 ETH → 100 lREACT, max 5 ETH per transaction) ([docs](https://dev.reactive.network/reactive-mainnet)).
     The faucet credits the address that sent the ETH, so do not point a public faucet at it.
   - **ETH** on Base Sepolia and Unichain Sepolia for gas and for each spoke's callback fees. Unichain
     Sepolia ETH can be bridged from Ethereum Sepolia through its `L1StandardBridge`.
   - **USDC** from [faucet.circle.com](https://faucet.circle.com) on both chains (20 USDC every 2 hours per
     chain). For more, `npm run fund-pools` buys Circle's testnet USDC with ETH on Uniswap v3 and adds it
     to a pool.
3. `./script/deploy.sh` deploys the hub, both spokes and their ERC-7683 resolvers, registers the spokes on
   the hub and sets the instant allowance and the fee schedule. Addresses land in `deployments/`. If a
   step fails (public RPCs do), repeat from it with `FROM=<step> ./script/deploy.sh`; `./script/verify.sh`
   then verifies every contract on Sourcify. The allowance defaults to 50 USDC refilling at 0.5 USDC/s
   (`BUDGET_CAP`, `BUDGET_REFILL`); size it to the pools with the hub's `setBudget(chainId, cap, refill)`.
4. `./script/deploy-rescue.sh` deploys Rescue on top: the guard on Lasna, Morpho's Chainlink oracle, a
   WETH/USDC market and the receiver on Base; then it points the guard at them.
5. EventTrigger and the ScheduledPayout example, on Lasna:
   `HUB=<hub> forge script script/DeployConditions.s.sol:DeployConditions --rpc-url $LASNA_RPC --broadcast`.
6. Payouts swapped into ETH on arrival: deploy the receiver with
   `POOL_MANAGER=0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408 forge script script/DeploySwapOnArrival.s.sol:DeploySwapOnArrival --rpc-url $BASE_SEPOLIA_RPC --broadcast`,
   then `cd harness && npm install && npm run uniswap -- setup --eth 0.9 --band 5` creates the ETH/USDC
   v4 pool the benchmarks trade in, with liquidity 5% either side of Chainlink's price.
7. Fund every reactive contract (the hub, the guard, EventTrigger, ScheduledPayout) with
   `depositTo(address)` on Reactive's system contract `0x8888888888888888888888888888888888888888`.
   Reactive charges those reserves before a contract's own balance, and a contract in debt hears nothing
   until it is paid: see "Keep the hub funded" in [docs/SECURITY.md](docs/SECURITY.md#liveness). A
   transfer costs the hub about 0.105 lREACT, and the harness refuses to open an order when the hub is in
   debt or nearly empty.
8. `npm run seed -- --network testnet --amount 15` (in `harness/`) adds the first liquidity on both
   chains.
9. Run the benchmarks below, then `npm run judges` regenerates [JUDGES.md](JUDGES.md), the latency table in
   this README and [docs/LATENCY.md](docs/LATENCY.md), and [docs/SUBMISSION.md](docs/SUBMISSION.md). Set
   `REPO_URL`, `VIDEO_URL` and `DASHBOARD_URL` to fill in the links.

## Reproduce every number

Each row of the latency table comes from one command in `harness/`, and each run is written to
`harness/results/` as it finishes, with its transactions.

| Row | Command | Recorded in |
|---|---|---|
| USDC sent on Unichain or Base | `npm run latency -- --network testnet --direction balanced --count 300 --amount 0.5-60` | `latency-testnet-*.csv` |
| Transfers of 1,000 to 1,400 USDC (same two rows) | `npm run latency -- --network testnet --direction balanced --count 8 --amount 1000-1400 --interval 480000` | `latency-testnet-*.csv` |
| Over the allowance (held) | `npm run latency -- --network testnet --direction balanced --count 6 --amount 1600-1900 --timeout 300` | `latency-testnet-*.csv` |
| A borrow puts a loan under its line | `npm run rescue-bench -- --runs 15 --reserve 40` | `benchmark-rescue-varied-testnet.json` |
| A market on Base resolves | `npm run trigger -- --mode market --outcome yes --amount 100-300` | `event-trigger-testnet.json` |
| Chainlink's ETH/USD crosses a line | `npm run trigger -- --mode price --below 1.5` (or `--above 1.5`); unattended: `bash bench-price.sh 20` | `event-trigger-testnet.json` |
| A Uniswap v4 trade takes ETH under a line | `npm run trigger -- --mode uniswap --amount 100-250 --sell 0.04` | `event-trigger-testnet.json` |
| A market resolves on Ethereum Sepolia | `npm run trigger -- --mode three` | `event-trigger-testnet.json` |
| Clearline pays someone on Base | `npm run trigger -- --mode chain` and `--mode paid` | `event-trigger-testnet.json` |
| An LP waits for liquidity | `npm run paths -- --network testnet --only lpwait --repeat 10` | `benchmark-lp-testnet.json` |
| A transfer settles into its origin's pool | `npm run settlement` | `settlement-testnet.json` |
| Callbacks and orders ended | `npm run callbacks` | `callbacks-testnet.json` |
| A polling keeper doing the same job | `npm run keeper -- --direction uni-base --count 40 --poll 1000` (all five batches: `bash keeper-all.sh`) | `keeper-testnet-*.csv` |

`bash bench-all.sh` runs every event benchmark in turn from one wallet, so runs never collide on nonces,
and stops after three failures in a row; `bash bench-big.sh` repeats markets and Uniswap with escrows of
100 to 300 USDC. `npm run recheck-uniswap` recomputes every recorded Uniswap run from the chains and
checks it against the price EventTrigger decided on. `npm run paths -- --network testnet` records each
flow once (instant, held, filled by a solver, missed by a hub in debt then announced again, expired then
refunded, queued then paid, LP deposit and withdrawal); it briefly changes the instant allowance and
restores it, so pause other traffic while it runs. `npm run report -- results/latency-testnet-*.csv`
prints percentiles for any set of transfer runs.

## Keep it live until judging

```bash
cd harness
nohup npm run bot -- --network testnet --every 180 --amount 0.2 --topup > bot.log 2>&1 &
```

The bot opens a small order every 3 minutes, alternating direction (its own orders recycle its USDC),
logs every loop to `results/bot-testnet.csv`, and every 10 orders checks the hub's lREACT and both
spokes' callback funds and debt. With `--topup` it refills them from its own wallet. Run it on a machine
that does not sleep. Its orders are labeled in JUDGES.md as our own test traffic, never as demand.

The hub is not the only contract that pays for its reactions. Keep reserves on the Rescue guard and on
EventTrigger too: while a price or Uniswap order is open, EventTrigger reacts to every update of that
feed or pool. [Reactive MCP](https://mcp.rnk.dev)'s `get_rc_health` reports each contract's debt,
reserves and whether every subscription is still active.

## Deployed contracts

| Contract | Chain | Address |
|---|---|---|
| ClearlineHub | Reactive Lasna (5318007) | [`0x2CF487db192434d9f84e048d9e97d02c7693Ecd5`](https://lasna.reactscan.net/address/0x2CF487db192434d9f84e048d9e97d02c7693Ecd5) |
| ClearlineHubModule | Reactive Lasna (5318007) | [`0x6f057DF6D5BF742e1a22C68B84630f7224E1BA97`](https://lasna.reactscan.net/address/0x6f057DF6D5BF742e1a22C68B84630f7224E1BA97) |
| ClearlineSpoke | Base Sepolia (84532) | [`0xAb713FfAEC50735438457ef7877eA38b2241a9A0`](https://sepolia.basescan.org/address/0xAb713FfAEC50735438457ef7877eA38b2241a9A0) |
| ClearlineSpoke | Unichain Sepolia (1301) | [`0xD35f565A654A5336C03895C698a049a3D97C87f5`](https://sepolia.uniscan.xyz/address/0xD35f565A654A5336C03895C698a049a3D97C87f5) |
| ClearlineResolver | Base Sepolia (84532) | [`0x1B0904de65906b1A8EC19888Ec8D53506B881127`](https://sepolia.basescan.org/address/0x1B0904de65906b1A8EC19888Ec8D53506B881127) |
| ClearlineResolver | Unichain Sepolia (1301) | [`0x0A45d982f1D071022056819d5f997b639E86b430`](https://sepolia.uniscan.xyz/address/0x0A45d982f1D071022056819d5f997b639E86b430) |
| RescueGuard | Reactive Lasna (5318007) | [`0xC968c576a342BD76EEAE292361F79dbeef907A63`](https://lasna.reactscan.net/address/0xC968c576a342BD76EEAE292361F79dbeef907A63) |
| RescueReceiver | Base Sepolia (84532) | [`0x8bBb55aBAa1af575C4ef9B82FfaAd54dbBf0a109`](https://sepolia.basescan.org/address/0x8bBb55aBAa1af575C4ef9B82FfaAd54dbBf0a109) |
| EventTrigger | Reactive Lasna (5318007) | [`0x16C9356ad12eaC7BFEfe74d593bce4D2122f4cA5`](https://lasna.reactscan.net/address/0x16C9356ad12eaC7BFEfe74d593bce4D2122f4cA5) |
| ScheduledPayout (example) | Reactive Lasna (5318007) | [`0xa359529aF597b73D9b78afd18c98F66165758309`](https://lasna.reactscan.net/address/0xa359529aF597b73D9b78afd18c98F66165758309) |
| DemoMarket (for EventTrigger demos) | Base Sepolia (84532) | [`0xeD09a258767Ec84BcC0d31a1F5C4568EaF7Ca6B2`](https://sepolia.basescan.org/address/0xeD09a258767Ec84BcC0d31a1F5C4568EaF7Ca6B2) |
| Morpho Blue WETH/USDC market, 86% LLTV | Base Sepolia (84532) | market `0x8de7f457d348380a9d9bfc69f685025a854ae00d332598de7ca60d320d4ef434`, oracle [`0xa02Eda45862Ade2024922877f56469afF875DF45`](https://sepolia.basescan.org/address/0xa02Eda45862Ade2024922877f56469afF875DF45) |

Source is verified on Sourcify for every contract we deployed (exact match; `./script/verify.sh`); Morpho Blue
and its oracle factory are Morpho's own deployments. This is the sixth deployment. v6 adds a lock to
standing orders, lets a condition refund the rest (`refundRest`), and adds `EventTrigger`. The five before it
are tagged [`deployed-v5`](https://github.com/jerrymusaga/clearline/tree/deployed-v5) (its vaults are paused),
[`deployed-v4`](https://github.com/jerrymusaga/clearline/tree/deployed-v4),
[`deployed-v3`](https://github.com/jerrymusaga/clearline/tree/deployed-v3),
[`deployed-v2`](https://github.com/jerrymusaga/clearline/tree/deployed-v2) and
[`deployed-2026-11-15`](https://github.com/jerrymusaga/clearline/tree/deployed-2026-11-15). Their measurements are
kept under `harness/results/`.

## Notes from running on Reactive

What Lasna taught us, from debt to gas caps to clocks that disagree, with what we changed each time:
[docs/REACTIVE-NOTES.md](docs/REACTIVE-NOTES.md).

## Security

Testnet software, unaudited. Trust assumptions, owner powers, the reorg budget and known limitations are
in [docs/SECURITY.md](docs/SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). `src/erc7683/IERC7683.sol` is transcribed from the ERC and is CC0.
