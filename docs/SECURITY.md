# Security model

Clearline is testnet software written for a buildathon. It is unaudited. This page says exactly what it
trusts, what each owner can and cannot do, how much the pool can lose to a reorganized deposit, what a
standing order's condition and Rescue can and cannot do with someone's money, and what the test suite
proves.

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
3. **The code.** No proxy and no upgrade path (the hub's module address is immutable), and no admin
   function that moves user or LP funds.
4. **For Rescue, Chainlink and Morpho Blue.** The guard reads the price from the Chainlink aggregator
   that the market's Morpho oracle reads, and keeps its own copy of the market from Morpho's events. Its
   decisions are only as good as those two sources (see [Rescue](#rescue)).

## The reorg budget

Each destination has a token bucket (`setBudget(dst, capacity, refillPerSecond)`). An order is delivered
instantly only if its `amountOut` fits what is left in the bucket; otherwise it waits `finalityDelay`
before delivery.

Worst case loss from origin reorgs is bounded by what can be delivered instantly inside the reorg window:

    maxExposure(window) = capacity + refillPerSecond × window

With the testnet settings (1,500 USDC capacity, 5 USDC/s refill, against pools of about 6,400 and 6,800
USDC), a 60-second reorg window exposes at most 1,800 USDC. On mainnet, capacity and refill would be sized against pool depth and the origin chain's actual
reorg behavior, and `finalityDelay` against its finality (for OP-stack chains, L1 finalization of the
batch). This is the same trade CCTP v2 Fast Transfer makes, where Circle backs pre-finality mints with
its own Fast Transfer Allowance; here the allowance is owned by LPs and enforced on-chain.

The hub cannot observe a reorg, so waiting alone proves nothing. After `finalityDelay`, the hub asks the
origin spoke whether the escrow is still there (`confirm`), and pays only if the spoke says it is. An
order whose escrow is gone ends at `Dropped` and nothing is paid
(`test_heldOrderWhoseDepositIsGoneIsDropped_notPaid`). The check reads the origin chain about 60 s after
the order was seen. A reorg deeper than that could still remove an escrow the hub has paid against;
settlement catches that case (below).

Two other paths pay money on one chain against money on the other, and both wait for the same check:

- **A standing order** releases nothing until its origin confirms its escrow (see
  [Standing orders](#standing-orders)).
- **An LP deposit** becomes shares only once its chain confirms it. Until then its LP cannot withdraw
  it and it is not counted in `totalAssets`. It does sit in that chain's liquidity, where it can pay
  transfers into that chain, because every payout is checked against the spoke's real balance. A deposit
  that is gone by confirmation never becomes shares, and the hub takes it out of that chain's inventory
  (`test_depositBecomesSharesOnlyOnceItsChainConfirmsIt`,
  `test_depositGoneByConfirmationNeverBecomesShares`).

So the instant budget is the only exposure to a reorg inside the window.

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

## LP deposits and withdrawals

- **A deposit becomes shares once its chain confirms it** (see [The reorg budget](#the-reorg-budget)),
  at the price before the deposit, so a late LP cannot take fees earned before they joined
  (`test_depositBecomesSharesOnlyOnceItsChainConfirmsIt`, `test_lateLpGetsFairShares`).
- **A withdrawal pays the fee of a transfer into that chain.** Shares are one ledger for both chains. So
  without a fee, an LP could deposit on Base and withdraw on Unichain seconds later. That would be a free
  transfer, using liquidity a transfer pays up to 40 bps for. The fee is what a transfer into that chain
  is quoted at that moment, and never less than the balanced fee (5 bps as deployed). It stays in the
  pool (`test_lpWithdrawalPaysTheFeeOfATransferIntoThatChain`). The last LP out pays none, since nobody
  is left to keep it (`test_theLastLpOutPaysNoFee`).
- **The LP sets the highest fee they accept** (`requestWithdrawal(shares, maxFeeBps)`). If the fee is
  higher when the withdrawal would be approved, the hub cancels it and gives the shares back
  (`test_withdrawalAboveTheLpsFeeLimitIsCancelled`).
- **A withdrawal is approved only when that chain's free liquidity covers it.** Free means
  `inventory − committed − reserved`, so liquidity promised to orders in flight is never paid out to an
  LP. Until then the withdrawal waits in that chain's line. The line is first come, first served: a
  later request never goes ahead of an earlier one
  (`test_withdrawalWaitsForCommittedLiquidity_andIsPaidWhenLiquidityArrives`). While a withdrawal waits,
  its shares stay in the pool and share its gains and losses. The amount is fixed when it is approved.
- **A waiting withdrawal can be cancelled** and its shares come back. Each cancel costs the hub a
  reaction, so a second one waits out a cooldown (`test_waitingWithdrawalCanBeCancelled_andItsSharesComeBack`,
  `test_cancellingAgainWaitsOutTheCooldown`).
- **The fee is kept only once the payout lands.** If the payout fails, the shares come back with the fee
  included (`test_aFailedLpPayoutGivesTheFeeBackToo`).
- **A long line cannot push a reaction over the gas cap.** The hub approves at most one waiting
  withdrawal per event, and each payout that lands approves the next
  (`test_servingWaitingWithdrawalsStaysUnderTheGasCap`).

## Standing orders

A standing order escrows USDC on one chain and pays it on the other in parts, whenever the condition
contract it names calls `ClearlineHub.release` from its own `react()`. Each part becomes an ordinary
order, so retries, the queue, expiry and settlement all apply to it.

What the hub enforces on every release:

- **Only the named condition releases.** `release` reverts for any other caller
  (`test_onlyTheConditionReleases`).
- **Only from a confirmed escrow.** After `finalityDelay` (60 s as deployed), the hub asks the origin
  spoke whether the escrow is still there. Nothing is released before it says yes, and the hub then tells
  the condition (`onConfirmed`). An escrow that is gone by then is dropped and its condition is told it
  is disarmed. A release never pays against an escrow that failed this check, so it needs no instant
  budget (`test_nothingIsReleasedBeforeTheEscrowIsFinal`).
- **Never more than remains** (`test_noMoreThanRemains`).
- **Only to the recipient, destination and payout data fixed when the order was opened.** A condition
  decides when and how much, never where. Whoever opens a standing order trusts its condition with that:
  it can release everything at once as soon as the escrow is confirmed, and Clearline's fee is charged on
  each part. It cannot send the money anywhere else.
- **No solver fills.** A released part's nonce carries `RELEASE_BIT`, and `fill` refuses it: its payout
  data must reach the recipient, and only the pool sends it (`test_solversCannotFillAReleasedPart`).
- **A part the destination does not pay comes back.** If it is not paid within `RELEASE_WINDOW`
  (5 minutes), it returns to the standing order, or to the owner if they cancelled meanwhile
  (`test_anUnpaidPartReturnsToTheStandingOrder`,
  `test_cancelWhileAPartIsInFlightRefundsItTooIfItComesBack`).
- **Only the owner cancels, and not before the order's lock.** `lockedUntil`, fixed when the order is
  opened and at most a year ahead, stops the owner from pulling out before a result is known. 0 means
  no lock. What was not released comes back (`test_cancelRefundsWhatWasNotReleased`,
  `test_onlyTheOwnerCancels`, `test_aLockedOrderCannotBeCancelledUntilItsTime`,
  `test_aLockOverAYearIsRefused`).
- **The condition can end the order instead.** `refundRest` sends everything not released back to the
  owner, lock or not. It has the same checks as `release`: only the named condition, only once the
  escrow is confirmed, never from inside a notification. Parts already released still pay, and a part
  that comes back afterwards goes to the owner (`test_theConditionRefundsWhatWasNotReleased`,
  `test_onlyTheConditionRefunds`, `test_aRefundWhileAPartIsInFlightTakesThePartTooIfItComesBack`).
- **A lost refund is sent again.** If the refund callback is lost, the owner cancelling again, or
  anyone announcing the order again, makes the hub re-send it, so a locked order's refund does not
  wait for its lock (`test_aLostRefundIsSentAgainWhenTheOwnerAsks`,
  `test_aLostRefundOfALockedOrderIsSentAgainWhenAnyoneAnnouncesIt`).

Neither contract on the side can block the hub or a payout:

- The hub tells the condition what happened (`onArmed`, `onConfirmed`, `onReleaseClosed`, `onDisarmed`)
  with 250k gas,
  copies nothing back and ignores a revert. A condition cannot release or refund from inside one of
  these calls (`test_aConditionThatRevertsCannotStopTheHub`,
  `test_aConditionCannotReleaseWhileBeingNotified`).
- The destination spoke pays the recipient, then calls its `onClearlinePayout` with the payout data and
  300k gas. A recipient that reverts or burns gas cannot undo the payout or make it cost more. If it
  reverts, it keeps the tokens (`test_aRecipientThatRevertsCannotUndoThePayout`,
  `test_aRecipientThatBurnsGasCostsNoMoreThanTheCap`).
- Condition data and payout data are capped at 512 bytes each.

## Rescue

Rescue is the first condition: `RescueGuard` on Reactive Lasna and `RescueReceiver` on Base Sepolia. A
borrower protects their Morpho Blue loan on Base by opening a standing order on Unichain that names the
guard as its condition, the receiver as its recipient, and themselves as the payout data.

**What the guard accepts as a plan.** It ignores a standing order (`PlanIgnored`) unless all of these hold:

- the order pays the receiver, on the loan's chain, with the borrower as the payout data;
- its line is above Morpho's liquidation line, and its target is above its line;
- the borrower opened it.

A borrower has one plan, and their newer standing order replaces the older one
(`test_APlanThatWouldNotRepayTheLoanIsIgnored`, `test_AStrangersPlanForTheLoanIsIgnored`,
`test_ABorrowersNewerPlanReplacesTheirOld`).

A plan takes one of the guard's 16 places only while its borrower has a loan. If all 16 are taken when
the borrower borrows, the guard switches the plan off and says so (`PlanIgnored` with reason 2), and the
borrower can open it again later (`test_APlanWithoutALoanTakesNoPlaceUntilItBorrows`,
`test_ABorrowerWhoBorrowsAgainWhileTheGuardIsFullIsToldAndCanProtectAgain`).

A plan rescues nothing until Clearline has confirmed its reserve. If the loan falls under its line
before that, the guard starts the rescue in the block after the confirmation
(`test_APriceDropBeforeTheReserveIsFinalWaitsThenRescues`,
`test_AConfirmedReserveRescuesALoanAlreadyUnderItsLine`).

**What a rescue can do with the money.**

- **Who pays the receiver.** It accepts a call only from Base's spoke.
- **Where the money goes.** It repays at most the borrower's debt, and sends whatever the loan did not
  need to the borrower in the same transaction
  (`test_OnlyTheGuardReleasesAndOnlyClearlinePaysTheReceiver`). When the payment clears the loan, it
  repays by shares, so no dust of debt is left. If the borrower cannot receive the rest (for example, a
  blocklisted address), the receiver holds it, and the borrower takes it with `claim(to)`
  (`test_repaymentToAnAddressThatCannotReceive_isClaimable`).
- **How much.** A rescue sends what brings the loan back to its target, grossed up for Clearline's fee.
  It never sends more than is left in the plan, or more than `maxRescue` (50 USDC as deployed).
- **How often.** One rescue per borrower is in flight at a time. If Clearline has not reported on a
  rescue after 10 minutes, it no longer blocks the next. A release that is refused, or comes back
  unpaid, pauses that borrower for 2 minutes.

**What the guard knows, and so what it can get wrong.** It keeps its own copy of the market from Morpho's
events: each loan's shares and collateral, and the market's totals with the interest Morpho books. It
also keeps the latest answer from the Chainlink aggregator behind the market's oracle. From these it
computes health the way Morpho does. So:

- It must be configured before anyone borrows in the market. A loan opened earlier is invisible to it,
  and the market totals it keeps would be wrong for every loan. Each time we replaced the guard, we
  closed and reopened our loan (`loan.reopened` in `harness/results/rescue-testnet.json`).
- Interest Morpho has not booked yet is not counted. In a market where nothing happens for a while,
  health reads slightly high.
- A guard in debt misses events, and Reactive Network does not deliver them later, so its copy of a loan
  can be wrong afterwards. The operator must keep it funded.
- It does not check how old the price is. Neither does Morpho's Chainlink oracle.
- When Chainlink replaces the aggregator behind the feed, the guard hears no prices until the owner calls
  `setFeed`.

**When it looks.** Every price update the guard hears is a reaction it pays for. So it changes speed
with how close the nearest loan is to its line:

- **Within 10%:** it follows every ETH/USD update.
- **Within 25%:** it rests, and every 1,000 Lasna blocks (about 19 minutes) it listens for the next
  update.
- **Further away:** it does the same every 10,000 blocks (about 3 hours).

A borrow or a collateral withdrawal is heard at once at every speed; only price moves wait. Between two
looks, ETH has to fall at least 9% for a loan in the middle band to reach its line, and at least 20% for
one in the far band. The guard rescues it at its next look.

Take a 1.30 line as an example. For Morpho to liquidate the loan before that look, ETH would have to
fall at least 30% within one middle-band wait (about 19 minutes), or 38% within one far-band wait
(about 3 hours) (`test_TheSlowCronWakesItAndADropIsThenRescued`,
`test_ABorrowNearTheLineWakesItAtOnce`, `test_ABorrowIntoTheMiddleBandWakesAFarGuard`).

**Who can change it.**

- **The guard's owner** configures it once. They can follow Chainlink to a new aggregator (`setFeed`),
  change `maxRescue`, and take back the lREACT the guard holds (`withdrawReact`), which stops it reacting
  until it is funded again (`test_OnlyTheOwnerTakesBackTheGuardsReact`).
  - With a feed of their own, the owner could make the guard rescue loans that are not under their
    lines. The money would still only repay each borrower's own loan, less Clearline's fee.
  - Setting `maxRescue` to zero stops rescues.
  - The owner cannot send a reserve anywhere else, and the guard holds no USDC.
- **The receiver** has no owner.

**Limits.**

- **One market:** a guard watches one Morpho market.
- **Sixteen borrowers with loans at a time:** a borrower's place is freed when their plan ends
  (cancelled, or used up with no rescue in flight) or their loan is repaid in full, and their next plan
  or loan takes one again (`test_ACancelledPlanFreesItsPlace`, `test_AUsedUpPlanFreesItsPlace`,
  `test_RepayingInFullFreesThePlace`).
- **One rescue per reaction:** a release uses about 320k of a reaction's 900k gas. When several loans are
  under their lines at once, a cron ticks every block and starts one rescue per block
  (`test_ACrashUnderManyLoansRescuesOnePerBlock`).
- **Funding:** the guard pays for its reactions from lREACT the operator deposits. Measured: 0.258
  lREACT over its first 20 hours while every loan was far from its line, about 0.31 a day. While it follows every update it is about
  5.3 a day, measured on the first guard.

## What each owner can do

**Spoke owner (per chain):** enable/disable routes, set the fee (capped at 1%), set fill-window bounds and
the minimum amount, pause new orders and deposits (in-flight orders still deliver, settle and refund).
Cannot move escrow or liquidity. Cannot change the trusted hub or callback proxy (both immutable).

**Hub owner:** register a spoke once per chain (cannot replace it), set budgets and timing, change the
cron topic while idle, `kick` an order, LP payout or confirmation that ran out of retries, `writeOff` an order whose
settlement ran out of retries (this lowers the share price; it moves no tokens), `retrySettle` a
written-off order, `resumeInstant` after a halt, set the fee schedule (each fee is still capped at 1% by
the spoke), and `withdrawReact` to take back REACT the hub holds for its own reaction costs. The hub never
holds user or LP tokens; draining its REACT stops it reacting until anyone funds it again. Cannot call `react` (only the
system contract can), so cannot invent orders. A malicious hub owner registering a fake "spoke" on a new
chain still cannot get paid on Base or Unichain unless that spoke's owner has also enabled the fake
chain as a route: both owners would have to collude.

**The hub module.** The hub is two contracts, because as one it was over the 24,576-byte contract size
limit (EIP-170). `ClearlineHub` holds everything that reacts. Its fallback runs `ClearlineHubModule`
with `delegatecall` for the owner functions above and the reads. The module's address is fixed in the
hub's constructor and cannot be changed. Through the hub, it runs on the hub's storage and checks the
hub's owner. Called directly, it changes only its own storage, which nothing reads
(`test_moduleActsOnTheHubOnlyThroughTheHub`).

**Standing order owner:** cancel once the order's lock has passed, and get back whatever was not
released. Cannot change the condition, the recipient, the destination, the payout data or the lock
after opening.

**Rescue guard owner:** configure once, `setFeed`, `setMaxRescue`, `withdrawReact` (see
[Rescue](#rescue)). Can make rescues start early or stop them. Cannot move a reserve anywhere but the
borrower's own loan.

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
| LPs cannot withdraw liquidity promised to pending orders | `available = inventory − committed − reserved`; a withdrawal waits in its chain's line until it fits | `test_withdrawalWaitsForCommittedLiquidity_andIsPaidWhenLiquidityArrives` |
| LP shares add up | LP balances plus shares set aside for waiting withdrawals equal `totalShares` | `invariant_sharesAddUp` |
| Nothing is paid against money a held order, a standing order or an LP deposit no longer has | after `finalityDelay` the origin spoke confirms the escrow or deposit; if it is gone, the order is dropped, the standing order disarmed, the deposit never becomes shares | `test_heldOrderWhoseDepositIsGoneIsDropped_notPaid`, `test_nothingIsReleasedBeforeTheEscrowIsFinal`, `test_depositGoneByConfirmationNeverBecomesShares` |
| An LP withdrawal pays what a transfer into that chain pays, and never more than the LP allowed | the fee is the quoted route tier into that chain; above `maxFeeBps` the request is cancelled | `test_lpWithdrawalPaysTheFeeOfATransferIntoThatChain`, `test_withdrawalAboveTheLpsFeeLimitIsCancelled` |
| Late LPs cannot capture fees earned before they joined | shares minted at the pre-deposit price | `test_lateLpGetsFairShares` |
| react() fits the 900k reactive gas cap | every simulated react() runs under 900k; worst case measured 478k (the Rescue guard during a crash that puts 16 loans under their lines), 472k for the hub (approving a waiting LP withdrawal) | `test_reactStaysWellUnderTheGasCap`, `test_reactWithRepricing_staysUnderTheGasCap`, `test_servingWaitingWithdrawalsStaysUnderTheGasCap`, `test_ACrashUnderManyLoansRescuesOnePerBlock` |
| A lost event after an order's first only delays it | the hub re-sends its callback and the spoke emits the result again | fuzz `testFuzz_eventsLostAfterTheOpenOnlyDelayAnOrder` |
| An order or deposit the hub never saw can be brought in by anyone, once | `announce`, `announceDeposit`; the hub ignores a tracked order and credits a deposit id once | fuzz `testFuzz_aHubThatWasInDebtCatchesUpOnceEverythingIsAnnounced`, `test_depositTheHubMissed_isCreditedOnceAnnounced_andOnlyOnce` |
| The hub's books match the spokes whatever order events arrive in | a payout reported before its funding is carried as a shortfall and repaid by the next credit | `test_payoutFundedByADepositTheHubMissed_keepsTheBooksExact`, and the invariant runs, which lose events and put the hub in debt at random |
| A standing order pays only when its condition says, only from a confirmed escrow, and only to its own recipient | `release` checks the caller, that the escrow was confirmed, and what remains; the recipient is fixed in the order | `test_onlyTheConditionReleases`, `test_nothingIsReleasedBeforeTheEscrowIsFinal`, `test_noMoreThanRemains` |
| A locked standing order cannot be pulled out early, and its unreleased money always goes back to its owner | the spoke refuses a cancel before `lockedUntil`; `refundRest` has `release`'s checks; a lost refund is re-sent on the next cancel or announcement; the invariant run ends with every standing escrow paid out or refunded | `test_aLockedOrderCannotBeCancelledUntilItsTime`, `test_theConditionRefundsWhatWasNotReleased`, `test_aLostRefundOfALockedOrderIsSentAgainWhenAnyoneAnnouncesIt`, `invariant_standingEscrowsNeverGrow` |
| A condition or a recipient cannot stop the hub or undo a payout | capped gas, reverts ignored, no release while the hub is notifying | `test_aConditionThatRevertsCannotStopTheHub`, `test_aConditionCannotReleaseWhileBeingNotified`, `test_aRecipientThatRevertsCannotUndoThePayout` |
| A rescue repays only the borrower's own loan, from a plan the borrower opened | the guard checks each plan; the receiver accepts only the spoke and sends the rest to the borrower | `test_OnlyTheGuardReleasesAndOnlyClearlinePaysTheReceiver`, `test_APlanThatWouldNotRepayTheLoanIsIgnored`, `test_AStrangersPlanForTheLoanIsIgnored` |
| A rescue restores the target and no more | the release is computed from the guard's copy of the loan, grossed up for the fee | `test_PriceDropRepaysTheLoanFromTheOtherChainInOneLoop` |

## Liveness

- **Lost or failed callbacks** are re-sent after `retryAfter`. After `maxAttempts` the item is marked
  `Stuck` and leaves the sweep; the owner can `kick` it. A confirmation that never comes back ends the
  same way (`ConfirmStuck`). Meanwhile a solver can still fill a held order whose confirmation is stuck,
  and is repaid once its escrow settles (`test_solverCanFillAHeldOrderWhoseConfirmationIsStuck`).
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

## Bugs found during development

The test suite found the first five; the rest were found in review.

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
6. **A stranger's plan replaced the borrower's.** Found in review on 2026-11-19.
   - **The bug:** the guard keeps one plan per borrower, and any newer standing order that named the
     borrower replaced it. A stranger could open a 1 USDC plan naming someone else's loan, then cancel
     it. The borrower's plan was replaced, then switched off, so their loan was left unprotected while
     their reserve sat unused.
   - **The fix:** the guard now accepts a plan only if the borrower opened it. With the check removed,
     `test_AStrangersPlanForTheLoanIsIgnored` fails.
   - **Deployed:** the v4 guard predated the fix. The v5 guard has it.
7. **Fixes found in two reviews of v5, before it was deployed.**
   - A withdrawal worth nothing could wait at the front of the line forever and block everyone behind
     it. It is now returned (`test_withdrawalWorthNothingIsRejected`).
   - A failed LP payout kept the withdrawal fee. The fee now comes back with the shares
     (`test_aFailedLpPayoutGivesTheFeeBackToo`).
   - The last LP out paid a fee that nobody was left to keep (`test_theLastLpOutPaysNoFee`).
   - Cancelling a withdrawal cost the hub a reaction each time, with no limit. Cancels now wait out a
     cooldown (`test_cancellingAgainWaitsOutTheCooldown`).
   - A held order whose confirmation ran out of retries could not be filled by a solver
     (`test_solverCanFillAHeldOrderWhoseConfirmationIsStuck`).
   - Plans with no loan behind them could fill all 16 of the guard's places
     (`test_APlanWithoutALoanTakesNoPlaceUntilItBorrows`).
   - A loan already under its line when its reserve was confirmed waited for the next price update.
     The hub now tells the guard (`onConfirmed`), and the rescue starts in the next block
     (`test_AConfirmedReserveRescuesALoanAlreadyUnderItsLine`).
   - USDC the receiver could not send a borrower stayed in the receiver. It is now held for them to
     claim (`test_repaymentToAnAddressThatCannotReceive_isClaimable`).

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
  call and costs the hub one reaction; `cancelWithdrawal` is limited by a cooldown.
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
  behind it until liquidity covers it or it expires. The LP withdrawal line works the same way: a large
  withdrawal at the front holds up smaller ones until that chain has the liquidity, or its LP cancels.
  Fair, not maximally efficient.
- **Transfers come before waiting withdrawals.** A withdrawal is approved only from free liquidity, so
  steady demand into a chain can keep an LP waiting there. The LP can cancel, or withdraw on the other
  chain.
- **One token per deployment**, plain ERC-20 only (no fee-on-transfer or rebasing tokens).
- **LP shares are not transferable**; they live in the hub's ledger.
- **Confirmation is one look, about 60 s in.** A held order, a standing order and an LP deposit are
  checked once, `finalityDelay` after the hub saw them. A reorg deeper than that is caught at
  settlement for orders, as above, but not for an LP deposit that has already become shares. Mainnet
  would set `finalityDelay` against each chain's real finality.
- **The hub is two contracts.** Owner functions and reads run in `ClearlineHubModule` through the
  hub's fallback (see [What each owner can do](#what-each-owner-can-do)). The pair is fixed at
  deployment, so a bug in the module needs a new hub, like a bug anywhere else.
- **Rescue protects one market and at most 16 borrowers at a time per guard.** Between the guard's
  looks, a price move is seen late (see [Rescue](#rescue)).
  The guard pays for its reactions from lREACT the operator deposits, and a guard that runs out stops
  watching every loan.
- **A standing order's owner trusts its condition to decide when.** The condition can release everything
  as soon as the escrow is confirmed, or refund it. It cannot change where the money goes. With a lock,
  a condition that never decides keeps the money in escrow until the lock passes.
- **EventTrigger acts on events Reactive has seen, not on events the origin chain has finalized.** That
  is what lets it pay about two seconds after the event. If the event's block were reorganized away,
  the payout would stand. See [EventTrigger](EVENT-TRIGGER.md#what-it-trusts).
- **The hub's inventory figure is an estimate** that trails the spokes by one hop; the spokes are the source
  of truth and every payout is checked against their real balance.
- **The protocol does not move inventory between chains.** Fees follow inventory and steer flow back (see
  Inventory pricing), but nothing rebalances through a canonical bridge in the background. A route that
  only ever sees one-way demand ends with its liquidity on one chain; orders the other way then queue
  until an LP or a solver brings funds.
