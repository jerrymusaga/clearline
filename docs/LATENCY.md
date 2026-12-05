# Latency

The times in the table run from an event on one chain to a payment, read from the block timestamps of
both chains. The table is generated from the evidence in [`harness/results/`](../harness/results/) by
`npm run judges`, the same table as in the [README](../README.md#latency-measured-across-the-full-loop).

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

**Reliability:** the hub has sent 2,366 callbacks for 1,176 orders on these contracts. None needed a second try, and every order ended: paid and settled, or refunded in full (`npm run callbacks`).
<!-- measured:end -->

## How the runs spread

A median hides the slow runs. This is the share of runs paid within 1, 2 and 3 seconds, each on its
row's clock, and the slowest.

<!-- spread:start -->
| When | Runs | Within 1 s | Within 2 s | Within 3 s | Slowest |
|---|---|---|---|---|---|
| USDC is sent on Unichain | 439 | 96% | 100% | 100% | 2 s |
| USDC is sent on Base | 478 | 5% | 67% | 100% | 5 s |
| A borrow puts a Morpho loan under its line | 25 | 52% | 100% | 100% | 2.0 s |
| A market on Base resolves | 44 | 36% | 98% | 100% | 2.6 s |
| Chainlink's ETH/USD crosses a line | 7 | 29% | 100% | 100% | 1.8 s |
| A Uniswap v4 trade takes ETH under a line | 24 | 33% | 96% | 100% | 2.4 s |
| A market resolves on Ethereum Sepolia | 11 | 9% | 91% | 100% | 3 s |
| Clearline pays someone on Base | 26 | 0% | 42% | 96% | 6 s |
| USDC lands in a short pool while an LP waits | 12 | 0% | 58% | 100% | 3 s |
| A transfer is paid out | 100 | 48% | 92% | 100% | 3 s |
<!-- spread:end -->

## How close to the floor

Every loop has three steps no design can skip: the event's block on its chain, a Lasna block in which a
reactive contract handles it, and a block on the paying chain that includes the payout. On testnet, over
3,000 blocks each, Lasna made a block every 1.086 s, Base Sepolia every 0.200 s and Unichain Sepolia
every 1.000 s.

- **An event on Base, paid on Base** (a market, a price, a Uniswap trade, a rescue): the medians are 5
  to 6 Base blocks, about one Lasna block plus one Base block. The fastest runs, 3 blocks (0.6 s), are
  shorter than a Lasna block: the event landed just before Lasna's next one.
- **What Clearline adds to that:** no step of its own. The condition's decision and the hub's payout
  request are one Lasna transaction (the condition calls the hub from inside its `react()`), and the
  payout and any call on arrival are one transaction on the paying chain. A design where the condition
  emitted an event for a second reactive contract to hear would add a Lasna block, about 1.1 s, to every
  row.
- **Transfers** are timed on two chains' clocks, each in whole seconds. Paid on Base, almost every run
  reads 1 s. Paid on Unichain, the payout waits for Unichain's next block, made once a second, so most
  runs read 2 s: the difference between the two rows is the paying chain's block time, not Reactive's.
- **A third chain** (an event on Ethereum Sepolia) adds that chain's 12 s blocks before the event exists,
  not after: once it is in a block, the loop is the same.
- **Transfers over the instant allowance** wait for the origin by design (see Caveats), so they are a
  line under the table rather than a row in it.

## What is measured

For every order, `harness/src/latency.ts` records:

| Field | Meaning |
|---|---|
| `openTx`, `lasnaTx`, `deliverTx` | the three transactions of the loop: origin `open`, the hub's `react` on Lasna that requested the payout, the destination payout. Each one can be opened on an explorer. |
| `openTs`, `lasnaTs`, `deliverTs` | block timestamps (seconds) of those three transactions |
| `submitMs` | wall clock just before the `open` transaction is sent |
| `includedMs` | wall clock when the origin receipt is seen |
| `deliveredMs` | wall clock when the destination `Delivered` log for this order is seen |

From these it reports, per direction and overall:

- **user-felt** = `deliveredMs − submitMs`: from pressing send to funds on the other chain. This is the
  number a user experiences.
- **reactive loop** = `deliveredMs − includedMs`: from the origin event existing to the payout existing. This
  is the event → Reactive → callback loop the track asks about, on the wall clock.
- **chain clock** = `deliverTs − openTs`. Verifiable from block timestamps alone, and the figure we lead
  with. The per-leg split (`lasnaTs − openTs`, `deliverTs − lasnaTs`) is recorded in the CSV but not
  summarized: the three chains' clocks are not synchronized, and on testnet the Lasna block that reacts to
  an order often carries a timestamp one second *earlier* than the order's own L2 block.

The two clocks are never mixed: wall-clock figures come from one machine's clock, chain figures from block
timestamps.

## Caveats

- **Wall-clock figures depend on the observer.** They were taken from one machine polling public RPCs.
  Sending a transaction through them takes several round trips (gas estimate, nonce, fees, submit,
  receipt), which on our connection added about 2.6 s before the origin receipt even though Base Sepolia
  makes a block every 200 ms. A wallet next to a private RPC would see less.
- **Public RPC limits.** `sepolia.base.org` caps `eth_getLogs` at 200 blocks (40 s) and
  `sepolia.unichain.org` at 1000, and load-balanced nodes sometimes reject a block they have not seen yet.
  The harness scans in small ranges with a cursor and treats those rejections as "nothing yet".
- **Lasna gas tip.** Lasna rejects transactions with a zero priority fee while its RPC suggests zero; the
  harness sets 1 wei.
- **Polling granularity.** The harness polls receipts and logs every 50 ms, so wall-clock figures include up
  to ~50 ms of observation delay on each end. RPC latency adds to that; run the harness close to the RPCs.
- **Timestamp resolution.** Block timestamps have one-second resolution. Base Sepolia produces a block every
  200 ms, so several blocks share a timestamp; chain-clock legs are therefore whole seconds.
- **Instant path only.** Summaries include only orders that took the instant path. Orders over the instant
  allowance (an owner setting sized to the pools, `setBudget`: 1,500 USDC at once on the testnet pools, refilling at 5 USDC
  a second) wait `finalityDelay` (60 s) by design, then one more loop: the hub asks the origin spoke whether
  the escrow is still there, and requests the payout when the answer arrives. They are reported
  separately in the CSV (`instant=false`), and `npm run paths` records one with each step
  (`harness/results/paths-testnet.json`, flow `delayed`). LP deposits wait for the same check before
  they become shares.
- **Sequential vs burst.** Default runs open one order at a time. `--burst N` opens N concurrent orders per
  round to show behavior under load.

## Rescue, step by step

A rescue is timed on one chain's clock: from the Base block of the event that put the loan under its
line, to the Base block of the payout that repaid it. In between, the guard's reaction and Clearline's
release happen in one Lasna transaction.

A rescue on the v5 contracts, from
[`harness/results/rescue-testnet.json`](../harness/results/rescue-testnet.json):

| step | chain | block | timestamp | transaction |
|---|---|---|---|---|
| A Morpho borrow of 3 USDC takes the loan's health from 1.674 to 1.288, under its 1.30 line | Base Sepolia | 61644040 | 1795250676 | [`0x94a9bf9e…0aa088`](https://sepolia.basescan.org/tx/0x94a9bf9ee48b2ce199609097c62248312f2b4c827fbb8654154ac69e520aa088) |
| The guard reacts and calls `ClearlineHub.release`, which requests the payout | Reactive Lasna | 8880012 | 1795250676 | [`0x00b7ede1…3fc490`](https://lasna.reactscan.net/tx/0x00b7ede19778ce71177897a3e500e803ed1dae23f611f7308b143b7dd93fc490) |
| Base's pool pays RescueReceiver, which repays 1.457240 USDC of the loan in the same transaction; health 1.45 | Base Sepolia | 61644049 | 1795250678 | [`0xe594ce9d…c3a56b`](https://sepolia.basescan.org/tx/0xe594ce9dfa6eb2007b7a29a11dfe158674fc42abb161571f7f57d26d8bc3a56b) |

By timestamps that is 2 s. Because both ends are on Base, the blocks give a finer answer:

- **Base Sepolia's block clock.** It makes a block every 200 ms and gives the five blocks of each second
  the same timestamp.
- **Where the two ends fall.** The borrow's block was the fifth of its second, and the payout's block
  the fourth of its second, nine blocks later.
- **Result:** by blocks, the loop took 1.8 s. The first rescue, on v4, took 6 blocks (1.2 s; archived in
  `harness/results/deployed-v4/rescue-testnet.json`).

That is the loop once the guard has heard the event. When it hears the event depends on what the event
is, and on how far the nearest protected loan is from its line:

| event | when the guard hears it |
|---|---|
| a borrow or a collateral withdrawal in the market | at once, at every speed |
| an ETH/USD update, while some loan is within 10% of its line | at once: it follows every update (Base Sepolia's feed updated 195 times in 13.5 hours) |
| an ETH/USD update, while the nearest loan is within 25% of its line | at the first update after its next look; it looks every 1,000 Lasna blocks (about 19 minutes) |
| an ETH/USD update, while every loan is further away | at the first update after its next look; it looks every 10,000 Lasna blocks (about 3 hours) |

Lasna's block time varies. Over the v4 guard's first day its blocks averaged 1.11 s, and one
10,000-block stretch took 3.9 hours. The two slower looks stretch with it.

Both recorded rescues were started by a borrow. A rescue started by a price update takes the same path from the
update on; on the simulator it lands one Reactive loop after the update
(`test_PriceDropRepaysTheLoanFromTheOtherChainInOneLoop`).

## Benchmarks, and what varies

Each benchmark varies what it can, so the times are not one lucky case repeated:

- **Transfers** ([`harness/results/latency-testnet-*.csv`](../harness/results/)): both directions,
  amounts drawn between 0.50 and 20 USDC, from more than one wallet; each row links the origin, Lasna and
  payout transactions.
- **Rescues** ([`benchmark-rescue-varied-testnet.json`](../harness/results/benchmark-rescue-varied-testnet.json)):
  each run borrows the loan to a random depth under its 1.30 line, from 1.18 to 1.29, and is repaid to
  1.45. The ten earlier runs at one depth are in
  [`benchmark-rescue-testnet.json`](../harness/results/benchmark-rescue-testnet.json).
- **Events** ([`event-trigger-testnet.json`](../harness/results/event-trigger-testnet.json)): markets
  resolving YES (paid) and NO (refunded in full on Unichain); Chainlink's ETH/USD crossing a line set
  above and below the current price; a Uniswap v4 trade taking ETH under a line, paid as ETH from 5 to
  30 USDC; a market on Ethereum Sepolia; one Clearline payment releasing the next on the other chain.
  The harness makes each event happen only after the hub has confirmed the order's escrow, so each
  time measures Reactive and the paying chain, not the deposit.
- **LP withdrawals that waited** ([`benchmark-lp-testnet.json`](../harness/results/benchmark-lp-testnet.json)):
  a withdrawal larger than the pool's free USDC waits in line on the hub, and is paid when a transfer's
  escrow settles into that pool; timed from the settlement's block to the LP's payout block.
- **Settlement** ([`settlement-testnet.json`](../harness/results/settlement-testnet.json)): after each
  payout, the escrow on the origin settles into that chain's pool.

Results from the v5 contracts are kept under [`harness/results/deployed-v5/`](../harness/results/) and
are not in the table.

## Reproduce

Needs funded keys in `harness/.env` (see [`deployments/testnet.env`](../deployments/testnet.env)).
Each runner checks that the hub and the paying pool can carry the run before it starts.

```bash
cd harness && npm install
npm run latency -- --network testnet --count 100 --amount 0.5-20 --interval 4000   # transfers
npm run latency -- --network testnet --direction base-uni --count 10 --burst 5     # under load
npm run trigger -- --mode market --outcome yes --amount 0.5-5                      # or: price, uniswap, three, chain, paid
npm run rescue-bench -- --runs 15 --reserve 40
npm run paths -- --only lpwait --repeat 5                                          # LP withdrawals that wait
bash bench-all.sh                                                                  # every event benchmark in turn
npm run callbacks && npm run settlement
npm run judges                                                                     # regenerates the tables here and in the README
```

## Baselines for comparison

| System | What the user waits for | Published figure |
|---|---|---|
| CCTP Fast Transfer | Circle attests after 1 block confirmation, then someone submits the mint on the destination | about 8 s to attest from Base or Unichain, 20 s from Ethereum ([Circle](https://developers.circle.com/cctp/required-block-confirmations)); the mint comes after |
| CCTP standard | hard finality | 13–19 min on Ethereum and L2s ([Across](https://across.to/blog/cctpv2)) |
| Across solver repayment | solver waits for the next repayment bundle, then its challenge window (users are paid by the solver up front) | 30 to 61 minutes: bundles a median 31 minutes apart and a 30-minute window, read from Across's HubPool on Ethereum by `harness/src/across.ts` |

### A polling keeper, measured

The off-chain way to do this job is a keeper: a program that polls the origin chain for a deposit and
pays the sender on the other chain from its own wallet. We ran one, [`harness/src/keeper.ts`](../harness/src/keeper.ts),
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

## Local devnet numbers (not a benchmark)

On the local devnet (anvil chains with Lasna 1 s, Base Sepolia 200 ms and Unichain Sepolia 1 s blocks, and
a TypeScript stand-in for Reactive Network), 30 instant orders in both directions measured user-felt p50
1.9 s, p99 2.5 s. This validates the pipeline only; the real figures must come from testnet.
