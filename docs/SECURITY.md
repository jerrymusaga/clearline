# Security model

Clearline is testnet software written for a buildathon. It is unaudited. This page says exactly what it
trusts, what each owner can and cannot do, how much the pool can lose to a reorganized deposit, and what
the test suite proves.

## What you trust

1. **Reactive Network.** The hub acts on logs that Reactive Network's validators observe on Base Sepolia
   and Unichain Sepolia, and its callbacks reach the spokes through Reactive's callback proxies. If the
   validator set reported a log that never happened, the hub would pay for it. This is the same class of
   trust as any bridge's verifier set (a multisig, an attester, a DVN set). Omni runs CometBFT with
   instant finality, so the Reactive side itself does not reorganize.
2. **Origin finality.** Reactive treats an observed origin event as canonical even if the origin chain
   later reorganizes ([Intents, Solvers, and Borrowed Certainty](https://blog.reactive.network/intents-solvers-and-borrowed-certainty/)).
   An instant payout is therefore made before the origin deposit is final. If that deposit is later
   reorganized away, the pool has paid for nothing. Clearline does not pretend this away: it bounds it.
3. **The code.** No proxy, no upgrade path, no admin function that moves user or LP funds.

## The reorg budget

Each destination has a token bucket (`setBudget(dst, capacity, refillPerSecond)`). An order is delivered
instantly only if its `amountOut` fits what is left in the bucket; otherwise it waits `finalityDelay`
before delivery.

Worst case loss from origin reorgs is bounded by what can be delivered instantly inside the reorg window:

    maxExposure(window) = capacity + refillPerSecond × window

With the testnet defaults (50 USDC capacity, 0.5 USDC/s refill), a 60-second reorg window exposes at most
80 USDC. On mainnet, capacity and refill would be sized against pool depth and the origin chain's actual
reorg behavior, and `finalityDelay` against its finality (for OP-stack chains, L1 finalization of the
batch). This is the same trade CCTP v2 Fast Transfer makes, where Circle backs pre-finality mints with
its own Fast Transfer Allowance; here the allowance is owned by LPs and enforced on-chain.

`finalityDelay` is a waiting policy, not a proof: the hub cannot observe a reorg. Its job is to move
large orders to a point where a reorg is far less likely.

### What happens when the loss is real

If an instant payout's origin deposit is reorganized away, the hub's settle callback reaches an origin
spoke that holds no escrow for that order. The spoke does not revert; it emits `SettleRejected`. The hub
reacts to that in the next Reactive block:

1. **The loss is taken at once.** The order's escrow leaves `pendingCredit`, so `totalAssets` and the share
   price drop for every LP in proportion. Without this the pool would keep counting escrow that does not
   exist, and whoever withdrew last would carry the whole loss.
2. **Instant delivery from that chain is halted.** `instantHalted[originChainId]` is set and every later
   order from that chain waits `finalityDelay`, whatever the budget says. Orders from other chains are not
   affected, and orders from the halted chain still complete. The owner turns it back on with
   `resumeInstant` after looking at what happened.

So the budget bounds what one reorg can cost, and the halt means a second one cannot follow it unnoticed.
The hub still cannot *observe* a reorg directly; it observes its consequence at settlement, which for an
instant order arrives a few seconds after the payout.

If the reorganized transaction is later included again and recreates the same order, `retrySettle` asks
the origin once more and the pool gets the escrow back. If the settle callback itself never arrives (a
liveness failure, not a reorg), the order ends at `Stuck` and the owner can `writeOff` it by hand.

Tests: `test_reorgedDeposit_isWrittenOffAtOnce_andEveryLpSharesTheLoss`,
`test_reorgedDeposit_haltsInstantDeliveryFromThatChainOnly`,
`test_retrySettle_recoversADepositThatWasIncludedAgain`,
`test_writtenOffOrder_isRecoveredIfItsEscrowSettlesAfterAll`.

## Solver fills

`fill(order, repayTo)` is permissionless. What keeps it safe for the pool and for users:

- **The destination still decides.** A fill succeeds only while the order is unpaid, unexpired and before
  its deadline, and marks it paid in the same transaction. After that it cannot expire, so it cannot be
  refunded, so the escrow has exactly one place to go. A fill after the pool paid, or after the deadline,
  reverts. Fuzzed with a solver and the pool racing for the same orders
  (`testFuzz_solverAndPoolNeverBothPay`) and included in the invariant campaign.
- **The solver uses their own money.** The pool's liquidity does not move, the hub does not count the
  escrow as the pool's, and LP share price is unchanged. The solver earns the order's fee.
- **The solver carries the origin risk they chose.** The destination cannot know whether an order exists
  on the origin. A solver who fills an order whose deposit was reorganized away, or that was never opened,
  has paid the recipient and is not repaid; LPs lose nothing
  (`test_solverNotThePool_carriesAReorgedDeposit`). The resolver states this as the named assumption
  `clearline.origin-escrow`, and repayment's dependence on Reactive Network as
  `reactive-network.settlement`.
- **Repayment that cannot be pushed is held.** If `repayTo` cannot receive the token, the amount is
  claimable from the origin spoke with `claim`.

## Inventory pricing

With a fee schedule set, the hub quotes each route's fee from the destination's share of the pool's free
liquidity (inventory minus what is promised to pending orders and withdrawals). A chain holding exactly
its even share has ratio 10 000.

| destination ratio | tier | default fee |
|---|---|---|
| ≥ 15 000 (1.5× its share or more) | 0 | 1 bps |
| ≥ 8 000 | 1 | 5 bps (base) |
| ≥ 5 000 | 2 | 10 bps |
| ≥ 2 500 | 3 | 20 bps |
| below | 4 | 40 bps |

- A tier changes only when the ratio is 500 past the boundary, so a pool resting on a boundary does not
  buy a callback on every order.
- Quotes carry an increasing epoch; a spoke ignores one that arrives out of order. The spoke caps any quote
  at `MAX_FEE_BPS` (1%), a constant, so that is the most a user can ever be charged.
- A quote can change between a user reading it and their order being included. `openAtLeast` and
  `openWithPermit` take a `minAmountOut`.
- If a requote callback is lost the spoke keeps its previous fee until the next tier change. That costs
  the pool some pricing accuracy, never funds.
- `setRouteFee` emits no event on the spoke on purpose: the hub is subscribed to every spoke event and
  pays for each reaction. The hub's `RouteRepriced` event is the record.

Tests: `test/ClearlineFees.t.sol`. The invariant campaign runs with pricing on.

## What each owner can do

**Spoke owner (per chain):** enable/disable routes, set the fee (capped at 1%), set fill-window bounds and
the minimum amount, pause new orders and deposits (in-flight orders still deliver, settle and refund).
Cannot move escrow or liquidity. Cannot change the trusted hub or callback proxy (both immutable).

**Hub owner:** register a spoke once per chain (cannot replace it), set budgets and timing, change the
cron topic while idle, `kick` an order or LP payout that ran out of retries, `writeOff` an order whose
settlement ran out of retries (this lowers the share price; it moves no tokens), `retrySettle` a
written-off order, `resumeInstant` after a halt, set the fee schedule (each fee is still capped at 1% by
the spoke), and `withdrawReact` to take back REACT the hub holds for its own reaction costs. The hub never
holds user or LP tokens; draining its REACT stops it reacting until anyone funds it again. Cannot call `react` (only the
system contract can), so cannot invent orders. A malicious hub owner registering a fake "spoke" on a new
chain still cannot get paid on Base or Unichain unless that spoke's owner has also enabled the fake
chain as a route: both owners would have to collude.

## Callback authentication

Every callback on a spoke checks two things: the caller is this chain's Reactive callback proxy
(`onlyServiceProvider`), and the address the network injected as the first argument is the hub
(`onlyCallbackSender`). Without the first check anyone could call the spoke directly; without the second,
any reactive contract on the network could drive it through the proxy. Tests:
`test_forgedCallbacks_areRejected`, `test_reactIsOnlyCallableBySystem`,
`test_hubIgnoresLogsFromUnknownContracts`, `test_hubRejectsOrderWhoseIdDoesNotMatch`.

`openWithPermit` ignores a permit that fails, because anyone can submit a pending permit first; the
token transfer that follows still requires the allowance. Tests:
`test_openWithPermit_worksWhenThePermitWasSubmittedFirst`,
`test_openWithPermit_badSignatureAndNoAllowance_reverts`.

The destination recomputes the order id from the full order it is asked to pay, so the hub cannot pay a
different amount or recipient than the one the user signed up for on the origin.

## Safety properties (tested)

| Property | How it is enforced | Where it is tested |
|---|---|---|
| An order is never both paid and refunded | the destination alone decides paid vs expired; the hub refunds only after `Expired`, settles only after `Delivered` | invariant `invariant_noOrderIsPaidAndRefunded`, fuzz `testFuzz_everyOrderResolvesExactlyOnce` |
| An escrow is released to the pool only for a paid order | same | same |
| Each spoke's token balance equals `liquidity + escrowed + unclaimed` | all accounting moves with the tokens | `invariant_spokesAreSolvent` |
| Callbacks are idempotent | every callback re-emits the current state when repeated | `test_replayedCallbackIsIdempotent` |
| Nothing pays after the deadline | checked on delivery and on queue drain | `test_lateDelivery_expiresInsteadOfPaying`, `test_drainExpiresStaleEntriesWithoutTheHub` |
| LPs cannot withdraw liquidity promised to pending orders | `available = inventory − committed − reserved` | `test_withdrawalCannotTakeCommittedLiquidity` |
| Late LPs cannot capture fees earned before they joined | shares minted at the pre-deposit price | `test_lateLpGetsFairShares` |
| react() fits the 900k reactive gas cap | every simulated react() runs under 900k; worst case measured ~536k | `test_reactStaysWellUnderTheGasCap`, `test_reactWithRepricing_staysUnderTheGasCap` |
| A lost event after an order's first only delays it | the hub re-sends its callback and the spoke emits the result again | fuzz `testFuzz_eventsLostAfterTheOpenOnlyDelayAnOrder` |
| An order or deposit the hub never saw can be brought in by anyone, once | `announce`, `announceDeposit`; the hub ignores a tracked order and credits a deposit id once | fuzz `testFuzz_aHubThatWasInDebtCatchesUpOnceEverythingIsAnnounced`, `test_depositTheHubMissed_isCreditedOnceAnnounced_andOnlyOnce` |
| The hub's books match the spokes whatever order events arrive in | a payout reported before its funding is carried as a shortfall and repaid by the next credit | `test_payoutFundedByADepositTheHubMissed_keepsTheBooksExact`, and the invariant runs, which lose events and put the hub in debt at random |

## Liveness

- **Lost or failed callbacks** are re-sent after `retryAfter`. After `maxAttempts` the item is marked
  `Stuck` and leaves the sweep; the owner can `kick` it.
- **Queued payouts** are nudged every `3 × retryAfter` so the destination re-checks its queue; nudges never
  count as failed attempts.
- **Unpaid orders** expire at their deadline and are refunded in full (fee included). If the sender
  cannot receive (e.g. a blocklisted address), the refund is held and claimable with `claim(to)`.
- **Recipients who cannot receive** cause the order to expire and be refunded instead of blocking the queue.
- **LP payouts overtaken by user flow** are cancelled after 10 minutes and the shares returned.
- **A contract in debt** receives nothing until its debt is paid, and what it missed is not delivered
  afterwards ([Reactive docs](https://dev.reactive.network/economy): the debt check comes before
  `react()` is called). `coverDebt()` is public on the hub and both spokes, and `depositTo` on the system
  contract or callback proxy works too.
- **A hub that missed events catches up.** For every event after an order's first, a missed event is only
  a delay: once the hub is paid up, its sweep re-sends the callback it was waiting on, and a spoke answers
  a repeated callback by emitting the result again. The two events that start something, `OrderOpened`
  and `LiquidityDeposited`, answer no callback, so the spoke lets anyone emit them again:
  `announce(order)` while the escrow is open, and `announceDeposit(depositId)`. The hub ignores an order
  it already tracks and credits each deposit id once, and an order or deposit can be announced at most
  once a minute. An order announced after its deadline is refunded; one that a solver filled in the
  meantime repays the solver. From the harness: `npm run announce -- --tx <hash>`.
- **The books stay exact when events arrive late.** If the hub is told of a payout before the deposit or
  settlement that funded it, which is what catching up looks like, it records the difference as a
  shortfall for that chain and the next credit pays it off. The share price is computed net of it, so an
  LP whose deposit is credited late pays the fair price.
- This is not hypothetical. Our own testnet hub used the last of its lREACT in a measurement run and sat
  in debt for 16 hours (2026-11-15 14:00 to 2026-11-16 06:18 UTC) before we noticed. Nothing had been
  opened or deposited in that window; the build deployed then could not have recovered it.

## Bugs the test suite found during development

1. **Share re-issue pricing.** When an LP payout failed, shares were re-issued after the reserved amount
   was already added back to the pool, under-pricing the LP by the reserved fraction. Fixed by pricing the
   re-issue first. (`test_failedLpPayout_restoresShares`)
2. **Refund before the origin deadline.** An order expired early (recipient cannot receive) made the hub
   ask the origin for a refund the origin correctly refuses until the deadline; the refusals counted as
   failures and the order would end up stuck. The hub now parks the refund until the deadline.
   (`test_blockedRecipient_expiresAndRefunds`)
3. **Payout stranded behind an expired order.** Found by the invariant suite: an LP payout queued behind
   an order that later expired was never re-checked. Expiry now drains the queue, and the hub nudges
   queued items. (`test_lpPayoutQueuedBehindExpiringOrder_isPaid`, `test_hubNudgePaysEntriesLeftByBoundedDrain`)
4. **LP payout overtaken by users.** Found by the invariant suite at higher depth: a user payout could use
   liquidity the hub had approved for an LP whose callback was delayed, leaving the LP queued forever.
   Users keep priority; the LP payout is now cancelled after a timeout and the shares returned.
   (`test_lpPayoutOvertakenByUsers_isCancelledAndSharesReturned`)
5. **Books drifted when events arrived out of order.** Found while teaching the simulator to lose events:
   the hub's inventory debit stopped at zero, so a payout reported before the deposit that funded it was
   forgotten, and the hub ended up overstating that chain's liquidity. The difference is now carried as a
   shortfall and repaid by the next credit. With the fix removed, the lost-event fuzz test and the
   invariant runs fail. (`test_payoutFundedByADepositTheHubMissed_keepsTheBooksExact`)

## Known limitations

- **An order or LP deposit made while the hub is in debt waits for someone to announce it.** Reactive
  Network does not deliver what a contract in debt missed, so the hub does not learn of either by itself.
  Nothing is lost: once the hub is paid up, `announce` or `announceDeposit` brings it in (see Liveness),
  and an order past its deadline is refunded. But no contract makes that call for the user. The sender,
  the LP, the operator or a front end has to, and until then the funds sit in the origin spoke. The
  operator should still keep the hub funded, or pause both spokes while it is not (`setPaused` blocks new
  orders and deposits; announcing still works). The harness refuses to open an order when the hub is in
  debt or cannot pay for it.
- **Spam costs the protocol, not the spammer.** Each order costs the hub about three reactive
  transactions (in REACT) and the spokes two callbacks (in ETH), while the user pays one origin
  transaction plus the route fee (1 to 40 bps). On Lasna that came to about 0.1 lREACT per order over 10
  timed orders. Spokes refuse orders under `minAmount` (0.1 USDC as deployed). On mainnet the
  fee would need a flat component that covers callback costs. `requestWithdrawal` is likewise cheap to
  call and costs the hub one reaction.
- **Fills of orders that do not exist** cost the hub one reaction each (it looks the order up and ignores
  it), like any other event a spoke emits. The filler has paid a real transfer to do it, but on a cheap
  chain that is less than the reaction costs. Same class as the item above; the fix is the same flat fee
  plus per-topic subscriptions.
- **Sweep throughput.** One cron tick services at most 6 live items (to stay well under the 900k gas cap),
  round-robin. With many orders in flight, retries and expiries are visited less often. Healthy orders do
  not need the sweep at all: they are driven by events. Use `CRON1_TOPIC` instead of `CRON10_TOPIC` for
  faster sweeps at higher cost.
- **Deadlines vs the finality delay.** An order over the instant budget waits `finalityDelay`; if its
  deadline is sooner, it is refunded instead. Wallets should pick deadlines well beyond `finalityDelay`.
- **Head-of-line blocking.** The payout queue is strictly FIFO: a large queued order delays smaller ones
  behind it until liquidity covers it or it expires. Fair, not maximally efficient.
- **One token per deployment**, plain ERC-20 only (no fee-on-transfer or rebasing tokens).
- **LP shares are not transferable**; they live in the hub's ledger.
- **The hub's inventory figure is an estimate** that trails the spokes by one hop; the spokes are the source
  of truth and every payout is checked against their real balance.
- **The protocol does not move inventory between chains.** Fees follow inventory and steer flow back (see
  Inventory pricing), but nothing rebalances through a canonical bridge in the background. A route that
  only ever sees one-way demand ends with its liquidity on one chain; orders the other way then queue
  until an LP or a solver brings funds.
