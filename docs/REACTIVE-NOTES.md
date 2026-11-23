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
its line. Within 25% it looks again every 1,000 Lasna blocks; further away, every 10,000. Resting,
it spends about 0.26 lREACT a day, about 20 times less. A borrow still wakes it at once, because
the guard always listens to the market's own events.

## The 900k gas cap shapes the design

Every `react()` must fit 900,000 gas. That rules out loops over everything:
- The hub's sweep visits at most a few items per tick, round-robin.
- The guard starts one rescue per reaction. When several loans are under their lines at once, a
  cron ticks every block and starts the next.
- LP withdrawals waiting in line are approved one per event.

Our worst measured reaction is 478k gas, the guard during a crash that puts 16 loans under their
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

## Small things

- **Lasna rejects a zero priority fee** while its RPC suggests zero. We send 1 wei.
- **Check the injected sender.** Vaults accept a callback only from their chain's callback proxy,
  and only when the injected first argument is the hub.
- **EIP-170 still applies.** The hub grew past 24,576 bytes. We split it: everything that reacts
  stays in `ClearlineHub`, and owner functions and reads run in `ClearlineHubModule` through
  `delegatecall`.
