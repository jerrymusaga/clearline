# Latency methodology

The track asks for latency "measured across the full loop (origin event → Reactive → callback), not just
one leg". This page defines exactly what the harness measures and how to reproduce it.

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
  budget wait `finalityDelay` (60 s) by design, then one more loop: the hub asks the origin spoke whether
  the escrow is still there, and requests the payout when the answer arrives. They are reported
  separately in the CSV (`instant=false`), and `npm run paths` records one with each step
  (`harness/results/paths-testnet.json`, flow `delayed`). LP deposits wait for the same check before
  they become shares.
- **Sequential vs burst.** Default runs open one order at a time. `--burst N` opens N concurrent orders per
  round to show behavior under load.

## Rescue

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

## Benchmarks (v6, testnet)

**Rescues.** Ten live rescues of the demo loan on the v6 contracts, one after another
([`harness/results/benchmark-rescue-testnet.json`](../harness/results/benchmark-rescue-testnet.json)): a
Morpho borrow put the loan just under its 1.30 line, and Base's pool repaid it to 1.45 with USDC released
from Unichain. Counted in Base Sepolia blocks from the borrow's block to the repayment's block:

| | Fastest | Median | Slowest | Mean |
|---|---|---|---|---|
| Borrow to repayment, by Base blocks | 0.8 s (4 blocks) | 1.0 s (5 blocks) | 2.0 s (10 blocks) | 1.08 s |
| By block timestamps | 0 s | 1 s | 2 s | |

An earlier batch on a 10 USDC reserve ran it dry after six full rescues and a partial seventh; the guard
then correctly released nothing. Both batches are in the file.

**EventTrigger.** Standing orders escrowed on Unichain and decided by an event on Base
([`harness/results/event-trigger-testnet.json`](../harness/results/event-trigger-testnet.json)):

| Event on Base | Outcome | Time |
|---|---|---|
| A market resolves YES | paid on Base | 3 Base blocks (0.6 s) after the result's block |
| A market resolves NO | the whole amount refunded on Unichain | 3 s after the result's block, by the two chains' timestamps |
| Chainlink ETH/USD updates to $1,636.13, below an order's $1,638.43 line | paid on Base | 6 Base blocks (1.2 s) after the update's block |

The price order was opened from MetaMask on the site, and its rule ignored updates in its first two minutes,
so the update that paid it came after the escrow was confirmed and the time measures only Reactive and Base.

## Benchmarks (v5, testnet, kept for comparison)

**Rescues.** Ten live rescues of the demo loan, one after another
([`harness/results/benchmark-rescue-testnet.json`](../harness/results/benchmark-rescue-testnet.json)). Each
time, a Morpho borrow put the loan just under its 1.30 line and Base's pool repaid it to 1.45 with USDC
released from Unichain. Counted in Base Sepolia blocks (200 ms each) from the borrow's block to the
repayment's block:

| | Fastest | Median | Slowest | Mean |
|---|---|---|---|---|
| Borrow to repayment, by Base blocks | 0.6 s (3 blocks) | 1.0 s (5 blocks) | 1.6 s (8 blocks) | 1.0 s |
| By block timestamps | 0 s | 1 s | 2 s | |

**LP withdrawals that waited.** Five withdrawals asked for more than Unichain held free, waited in
line on the hub, and were paid when a transfer's escrow settled into Unichain's pool
([`harness/results/benchmark-lp-testnet.json`](../harness/results/benchmark-lp-testnet.json)). From the
settlement's block to the LP's payout block, both on Unichain: 2 s in all five. A sixth run overlapped
the rescues, and a rescue's settlement freed the liquidity first; it is left out because it was paired
with the wrong event.

## Reproduce

```bash
cd harness && npm install
npm run latency -- --network testnet --count 100 --amount 0.5 --interval 2000
npm run latency -- --network testnet --direction base-uni --count 10 --burst 5
npm run report -- results/latency-testnet-*.csv   # writes results/summary.{md,json}
```

## Baselines for comparison

| System | What the user waits for | Published figure |
|---|---|---|
| CCTP Fast Transfer | Circle attests after 1 block confirmation, then someone submits the mint on the destination | about 8 s to attest from Base or Unichain, 20 s from Ethereum ([Circle](https://developers.circle.com/cctp/required-block-confirmations)); the mint comes after |
| CCTP standard | hard finality | 13–19 min on Ethereum and L2s ([Across](https://across.to/blog/cctpv2)) |
| Across solver repayment | solver waits for the next repayment bundle, then its challenge window (users are paid by the solver up front) | 30 to 61 minutes: bundles a median 31 minutes apart and a 30-minute window, read from Across's HubPool on Ethereum by `harness/src/across.ts` |

## Local devnet numbers (not a benchmark)

On the local devnet (anvil chains with Lasna 1 s, Base Sepolia 200 ms and Unichain Sepolia 1 s blocks, and
a TypeScript stand-in for Reactive Network), 30 instant orders in both directions measured user-felt p50
1.9 s, p99 2.5 s. This validates the pipeline only; the real figures must come from testnet.
