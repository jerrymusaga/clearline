# Clearline: instant routes with no off-chain parts

**USDC between Base Sepolia and Unichain Sepolia, paid on the destination 1 s after the origin block (median of 4 measured orders, slowest 2 s), with nothing off-chain in between and the pool's worst-case loss capped on-chain.**

Track: **Every Second Counts** · [Repository](https://github.com/jerrymusaga/clearline) · Demo video: _link_ · [JUDGES.md: verify in two minutes](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md)

## The problem

A new chain, or an app on one, needs USDC to move in and out in seconds. Every option today puts something off-chain in the middle:

- **Intent bridges** are instant only where solvers show up. Solvers front their own inventory, integrate each route, and wait to be repaid; Across, for example, batches repayments into [bundles every ~1.5 hours behind a challenge period](https://docs.across.to/introduction/actors). Reactive's own analysis is that [new protocols struggle to attract solvers](https://blog.reactive.network/intents-solvers-and-borrowed-certainty/), so markets fragment into walled gardens with thinner liquidity and worse prices.
- **Circle's CCTP Fast Transfer** takes [8–20 seconds](https://eco.com/support/en/articles/11813797), relies on Circle's attestation and someone to submit it on the destination, and exists only where Circle supports the chain.
- **Running your own relayer** means an off-chain key that has to stay online and be trusted.

## What Clearline does

A route is **two vaults and one reactive contract**. A user deposits on chain A. The hub, a reactive contract on Reactive Network, sees the deposit and tells the vault on chain B to pay the recipient from pooled liquidity, in the next Reactive block. The deposit then settles into the pool on chain A. Liquidity providers earn the fee (5 bps).

Launching a route needs only liquidity: no solver network, relayer or attester. Our deploy script launches one for any ERC-20 in one command.

## What one second buys

Measured on testnet over 4 orders: the destination paid **1 s after the origin block (median; slowest 2 s)**, by block timestamps anyone can check on the explorers. Watching from one machine through public RPCs, the payout was visible 2.46 s after the origin receipt (median), and 6.82 s after pressing send (p95 21.07 s), which includes signing and submitting the transaction. CCTP Fast Transfer publishes 8–20 s.

Reactive's previous version [made a block every ~7 seconds](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/), so a single Reactive block took nearly as long as CCTP Fast's best case. With Omni's ~1-second blocks and instant finality, a bridge with no off-chain parts becomes the fast option instead of the slow one. Fast blocks matter beyond the main loop too: a lost callback is re-sent within 20 s, an unpaid order is expired 5 s after its deadline, the instant budget refills every second, and a cron sweep runs only while something is in flight.

## Safety, stated up front

- **Instant only within a budget.** Each destination has a token bucket: 50 USDC, refilling at 0.5 USDC/s. Larger orders wait 60 s before payout. If an origin deposit were reorganized away after an instant payout, the most the pool could lose in a 60-second window is 50 + 0.5 × 60 = 80 USDC. Circle makes the same trade with its [Fast Transfer Allowance](https://across.to/blog/cctpv2); here the allowance belongs to LPs and is enforced on-chain.
- **Never both paid and refunded.** The destination is the single place that decides paid vs expired. An unpaid order is expired there and refunded in full on the origin without the user doing anything. Invariant-tested over tens of thousands of random multi-chain actions.
- **A reorg stops instant mode by itself.** If the origin has no escrow for an order the destination already paid, the origin vault says so, and the hub writes the loss off across all LP shares and makes every further order from that chain wait for finality. No one has to be watching.
- **Users first.** LPs cannot withdraw liquidity promised to pending orders.
- Everything we trust, every owner power, and every known limit: [SECURITY.md](https://github.com/jerrymusaga/clearline/blob/main/docs/SECURITY.md).

## How the reactive contract does the work

- Subscribes to every event of the vault on each chain when the route is registered.
- Runs a per-order state machine driven by logs from two chains: deliver, queue, expire, settle, refund.
- Sends callbacks to both chains; every callback is idempotent, so retries are always safe.
- Subscribes to cron only while orders are in flight and unsubscribes when idle, since ticks are billed even when nothing happens.
- Keeps the LP share ledger: it is the only contract that sees the pool's inventory on both chains at once.
- Settles for solvers. Any solver can pay an order the pool has not paid yet; the hub sees that fill on the destination and has the origin release the escrow to the solver, a few seconds later. An [ERC-7683 resolver](https://github.com/jerrymusaga/clearline/blob/main/src/erc7683/ClearlineResolver.sol) describes the order to solvers in the standard's own terms, with an estimated repayment delay of 15 seconds.
- Prices each route from that inventory. When one chain's free liquidity runs low, the hub raises the fee for sending into it and lowers the fee for sending out of it, with a callback to the vault, as soon as it sees the order that moved the balance. Flow that would drain the pool pays more; flow that rebalances it pays less.

Take Reactive out and you need a relayer network, a solver network or an attester.

## What is live

- Hub on Lasna `0x7dBD1bCac98A3Dc158A8851Ffc14B15992fFcC17`; vaults on Base Sepolia `0xAe8ba220d16442d7ea28741a4bA9f6cf3dd3a711` and Unichain Sepolia `0xd591CA4fC06735ac906361394432ad9975bCad34`.
- Traffic bot history: _after deploy_.
- Every flow (instant, delayed, queued then paid, expired then refunded, LP deposit and withdrawal) with its transactions on all three chains: [JUDGES.md](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md).

## Craft

- **85 tests in public CI**: end-to-end, unit, fuzz and invariants, against a simulated Reactive Network that enforces the 900k reactive gas cap and injects the callback sender the way the real proxy does. Worst-case `react()` uses about 534k gas.
- **Four bugs found by the test suite** and documented, including two that only the invariant runs surfaced.
- **One command** for a local three-chain devnet, one for a testnet deploy, and a latency harness that records all three transaction hashes for every order.

## Limits

Testnet only, unaudited. One token per route. The payout queue is strictly first-in first-out. Inventory does not rebalance itself yet. Each order costs the protocol two callbacks, so orders below 0.1 USDC are refused. Full list: [SECURITY.md](https://github.com/jerrymusaga/clearline/blob/main/docs/SECURITY.md#known-limitations).
