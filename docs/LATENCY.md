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
  budget wait `finalityDelay` by design and are reported separately in the CSV (`instant=false`).
- **Sequential vs burst.** Default runs open one order at a time. `--burst N` opens N concurrent orders per
  round to show behavior under load.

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
