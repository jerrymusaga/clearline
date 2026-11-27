# Field notes: running reactive contracts on Lasna

What building Clearline taught us about Reactive Network, in the order it bit us. Each note says
what happened and what we changed. Numbers are from our testnet runs.

## A contract in debt hears nothing, and nothing comes back later

When a reactive contract's balance can't cover a reaction, it goes into debt and receives no
events or cron ticks until the debt is paid. What it missed is never delivered afterwards. Our hub
ran dry once and sat in debt for 16 hours before we noticed.

What we changed:
- Every vault event the hub waits on can be asked for again: the hub re-sends its callback, and
  the vault answers a repeated callback by emitting the result again.
- The two events that start something (a new order, a new LP deposit) can be emitted again by
  anyone (`announce`, `announceDeposit`). The hub ignores what it already tracks.
- The hub's books stay exact in whatever order events arrive. A payout reported before the
  deposit that funded it is carried as a shortfall and repaid by the next credit.
- `coverDebt()` is public, and the site refuses to send while the hub can't pay for its reactions.

## Crons bill even when nothing is happening

A cron subscription costs a reaction on every tick, whether or not there is work. The hub
subscribes to its cron only while something is in flight and unsubscribes when idle. The example
condition `ScheduledPayout` subscribes when its first plan is confirmed.

## Let subscriptions follow your state

The first Rescue guard followed every ETH/USD update: 195 reactions in 13.5 hours, about 5.3
lREACT a day. It ran out. The guard now follows every update only while a loan is within 10% of
its line. Within 25% it looks again every 1,000 Lasna blocks; further away, every 10,000. Over its
first 20 hours resting it spent 0.258 lREACT, about 0.31 a day: about 17 times less. A borrow still wakes it at once, because
the guard always listens to the market's own events.

## The 900k gas cap shapes the design

Every `react()` must fit 900,000 gas. That rules out loops over everything:
- The hub's sweep visits at most a few items per tick, round-robin.
- The guard starts one rescue per reaction. When several loans are under their lines at once, a
  cron ticks every block and starts the next.
- LP withdrawals waiting in line are approved one per event.

- EventTrigger decides at most 8 orders per event filter. One event can settle all of them in one
  reaction, and it pays one per reaction; a one-block cron pays the rest.

Our heaviest reaction is 668k gas, in the simulator: EventTrigger deciding eight orders on one
event and paying one. The guard's heaviest is 478k, during a crash that puts 16 loans under their
lines.

## Reactive contracts can call each other

A condition contract releases a standing order by calling `ClearlineHub.release` from inside its
own `react()`. The hub requests the payout callback in that same Lasna transaction. The hub calls
the condition back (`onArmed`, `onConfirmed`, `onReleaseClosed`, `onDisarmed`) with capped gas,
ignores its reverts, and refuses a release from inside those calls, so a condition can't stall
the hub or re-enter it.

## The chains' clocks don't agree

Lasna's block for a reaction can carry a timestamp a second earlier than the L2 block whose event
it reacted to. We time every transfer on block timestamps, but never across chains for a single
leg: the full loop runs from the origin block to the destination block. Where both ends are on
Base, we count Base's 200 ms blocks for a finer figure.

## Reactive sees events before they are final

Reactive delivers an event as soon as its validators observe it, even if the origin chain later
reorganizes it away. So:
- An order is paid at once only within a rate-limited budget per destination, which bounds what a
  reorg can cost.
- Larger orders, standing orders and LP deposits wait `finalityDelay`. Then the hub asks the
  origin vault whether the money is still there, and pays only if it is.
- Evidence of a reorg (a settle reaching a vault with no escrow) halts instant payouts from that
  chain until the owner resumes them.

## What we would ask for

Five changes that would have removed code from Clearline or saved lREACT. Each comes from
something above that happened to us.

1. **Warn before debt, or hold the events.** The hub sat deaf for 16 hours, and every event in
   that time was lost. We built re-asks and `announce` to recover. An event emitted to the
   contract when its reserve falls under a threshold would let it slow itself down or ask for
   funds. Holding missed events for replay once the debt is paid would make recovery code
   unnecessary.
2. **Let a reactive contract see its own balance.** Code inside the ReactVM can't read its
   reserve on Lasna, so it can't decide to stop following a feed when funds run low. The guard's
   three listening speeds were set by hand from measured spend.
3. **Ranges in subscriptions.** A subscription matches exact topic values only. A rule like "pay
   when ETH/USD goes under 1,600" has to subscribe to every `AnswerUpdated` and test the price in
   `react()`, paying for every miss: about 0.8 lREACT an hour on Base Sepolia's Chainlink feed. A
   less-than or greater-than on an indexed topic would deliver only the crossing.
4. **A spend cap per subscription.** A queued payout kept the hub's cron running for about 40
   minutes until the hub fell into debt. A budget on a subscription (or "at most once every N
   blocks") would bound a bug or a busy feed without the contract having to notice.
5. **The origin block's timestamp and finality in `LogRecord`.** Neither is there today. Without
   the timestamp, a condition can't reason about when an event happened; Lasna's own clock can
   read a second earlier than the event's block. Without finality, every safe payout waits a
   fixed delay and then asks the origin vault again whether the money is still there.

## Small things

- **Lasna rejects a zero priority fee** while its RPC suggests zero. We send 1 wei.
- **Check the injected sender.** Vaults accept a callback only from their chain's callback proxy,
  and only when the injected first argument is the hub.
- **EIP-170 still applies.** The hub grew past 24,576 bytes. We split it: everything that reacts
  stays in `ClearlineHub`, and owner functions and reads run in `ClearlineHubModule` through
  `delegatecall`.
