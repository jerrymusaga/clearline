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

If an instant payout's origin deposit is reorganized away, the settle callback on the origin has no
escrow to release and fails until it runs out of retries. The order stops at `Stuck`. Until then the
missing escrow still counts toward `totalAssets`, so the share price overstates the pool and whoever
withdraws last would carry the entire loss. `writeOff(orderId)` removes it from the books, which spreads
the loss across all shares in proportion. It is only callable for orders stuck in settlement, and if the
escrow does settle later the pool recovers the amount. Tests:
`test_reorgedDeposit_isWrittenOff_andEveryLpSharesTheLoss`,
`test_writtenOffOrder_isRecoveredIfItsEscrowSettlesAfterAll`.

## What each owner can do

**Spoke owner (per chain):** enable/disable routes, set the fee (capped at 1%), set fill-window bounds and
the minimum amount, pause new orders and deposits (in-flight orders still deliver, settle and refund).
Cannot move escrow or liquidity. Cannot change the trusted hub or callback proxy (both immutable).

**Hub owner:** register a spoke once per chain (cannot replace it), set budgets and timing, change the
cron topic while idle, `kick` an order or LP payout that ran out of retries, `writeOff` an order whose
settlement ran out of retries (this lowers the share price; it moves no tokens). Cannot call `react` (only the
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
| react() fits the 900k reactive gas cap | every simulated react() runs under 900k; worst case measured ~534k | `test_reactStaysWellUnderTheGasCap` |

## Liveness

- **Lost or failed callbacks** are re-sent after `retryAfter`. After `maxAttempts` the item is marked
  `Stuck` and leaves the sweep; the owner can `kick` it.
- **Queued payouts** are nudged every `3 × retryAfter` so the destination re-checks its queue; nudges never
  count as failed attempts.
- **Unpaid orders** expire at their deadline and are refunded in full (fee included). If the sender
  cannot receive (e.g. a blocklisted address), the refund is held and claimable with `claim(to)`.
- **Recipients who cannot receive** cause the order to expire and be refunded instead of blocking the queue.
- **LP payouts overtaken by user flow** are cancelled after 10 minutes and the shares returned.
- **A contract in debt** receives nothing until its debt is paid. `coverDebt()` is public on the hub and
  both spokes, and `depositTo` on the system contract or callback proxy works too.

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

## Known limitations

- **Spam costs the protocol, not the spammer.** Each order costs the hub about three reactive
  transactions (in REACT) and the spokes two callbacks (in ETH), while the user pays one origin
  transaction plus a 5 bps fee. Spokes refuse orders under `minAmount` (0.1 USDC as deployed). On mainnet the
  fee would need a flat component that covers callback costs. `requestWithdrawal` is likewise cheap to
  call and costs the hub one reaction.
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
- **Inventory rebalancing is not automated.** Fees do not yet move with inventory, and there is no
  background canonical-bridge rebalancing.
