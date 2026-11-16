# Clearline: instant routes with no off-chain parts

**USDC between Base Sepolia and Unichain Sepolia, paid on the destination 1–2 s after the origin block in all 10 measured orders, with nothing off-chain in between and the pool's worst-case loss capped on-chain.**

Track: **Every Second Counts** · [Repository](https://github.com/jerrymusaga/clearline) · Demo video: _link_ · [JUDGES.md: verify in two minutes](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md)

## The problem

A new chain, or an app on one, needs USDC to move in and out in seconds. Every option today puts something off-chain in the middle:

- **Intent bridges** are instant only where solvers show up. Solvers front their own inventory, integrate each route, and wait to be repaid; Across, for example, batches repayments into [bundles every ~1.5 hours behind a challenge period](https://docs.across.to/introduction/actors). Reactive's own analysis is that [new protocols struggle to attract solvers](https://blog.reactive.network/intents-solvers-and-borrowed-certainty/), so markets fragment into walled gardens with thinner liquidity and worse prices.
- **Circle's CCTP Fast Transfer** takes [8–20 seconds](https://eco.com/support/en/articles/11813797), relies on Circle's attestation and someone to submit it on the destination, and exists only where Circle supports the chain.
- **Running your own relayer** means an off-chain key that has to stay online and be trusted.

## What Clearline does

A route is **two vaults and one reactive contract**. A user deposits on chain A. The hub, a reactive contract on Reactive Network, sees the deposit and tells the vault on chain B to pay the recipient from pooled liquidity, in the next Reactive block. The deposit then settles into the pool on chain A. Liquidity providers earn the fee: 5 bps while the pool is balanced, between 1 and 40 bps as it tilts.

Launching a route needs only liquidity: no solver network, relayer or attester. `script/deploy.sh` deploys one from two token addresses.

## Who uses it

| | What they do | What the speed is worth to them |
|---|---|---|
| Someone moving USDC | Signs once on the origin chain | Funds on the other chain 1–2 s after the origin block; CCTP Fast Transfer publishes 8–20 s |
| A liquidity provider | Deposits on either chain and earns the fee | The fee for draining a chain rises in the same reaction that sees it run low, so the pool is not emptied at a stale price |
| A solver | Pays orders the pool holds back, from its own funds | Repaid on the origin 1 s after its fill by block timestamps, in the one recorded run, against the ~1.5-hour bundles above. The same capital is free again at once |
| An app or wallet on a newer chain | Sends its users through one contract | A route needs liquidity and nothing else: no solver network to recruit, no relayer to run |

## What one second buys

Measured on testnet over 10 orders: the destination paid **1–2 s after the origin block** in every one, by block timestamps anyone can check on the explorers. Watching from one machine through public RPCs, the payout was visible 2.68 s after the origin receipt and 5.86 s after pressing send (medians), which includes signing and submitting the transaction. The slowest took 21.07 s to show up through those RPCs; by block timestamps that order was paid 2 s after its origin block. CCTP Fast Transfer publishes 8–20 s.

Reactive's previous version [made a block every ~7 seconds](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/), so a single Reactive block took nearly as long as CCTP Fast's best case. With Omni's ~1-second blocks and instant finality, a bridge with no off-chain parts becomes the fast option instead of the slow one. Fast blocks matter beyond the main loop too: a callback that goes unanswered is re-sent after 20 s, an unpaid order was refunded 13 s after its deadline in the recorded run, the instant budget refills every second, and a cron sweep runs only while something is in flight.

## Where it sits in the track

The track is for DeFi where reaction time matters, with every loop running from an event, through Reactive, to a callback. Its [announcement](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/) names four kinds of entry. Clearline is two of them.

- **"Withdrawal queues that settle the moment they can."** A payout the destination cannot cover waits in a first-in first-out queue and is paid by the transaction that brings liquidity back, whether that is an LP deposit or the settlement of an order going the other way. On testnet a queued payout was paid in [0x16ec88…cfc2a0](https://sepolia.uniscan.xyz/tx/0x16ec88f646b05cc4e0db75edc2734a5a967586e72899508e71a2fd2136cfc2a0), the transaction that deposited the missing liquidity. LP withdrawals take the same path: one requested on Base Sepolia ([0xa6dc44…97fbdc](https://sepolia.basescan.org/tx/0xa6dc44fd38dae3e76923d1c7dae455aea12b4a219b46bab9a4da751e8997fbdc)) was approved by the hub and paid 2 s later ([0x224b16…c0a172](https://sepolia.basescan.org/tx/0x224b166267542f0aa6666bd228435afb85e6030c6e6451636f0acecd6cc0a172)).
- **"Vaults that rebalance as conditions shift."** The two vaults are one pool, and the hub is the only contract that sees both. It reprices a route in the same reaction that sees its destination's inventory change: dearer into a chain that is running low, cheaper out of it. On testnet it requoted 9 times as liquidity left and returned, between 1 and 40 bps ([JUDGES.md, section 5](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md#5-fees-that-followed-inventory)). The vaults do not move funds between chains themselves; the fee is what brings flow back.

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

## On-chain proof

One order, from the origin event to the callback and back:

| step | chain | transaction |
|---|---|---|
| Origin event: `OrderOpened` | Base Sepolia | [`0xf0c78ef21a5a2ec25e1f2f76e24154acd52ee4a8c342939fbcd9ae3f2d59eeba`](https://sepolia.basescan.org/tx/0xf0c78ef21a5a2ec25e1f2f76e24154acd52ee4a8c342939fbcd9ae3f2d59eeba) |
| Reactive transaction: the hub's `react()` requests the payout | Reactive Lasna | [`0x906404470cea5d25ca788785ec94d669f5aeadde9b28642663677470f725b318`](https://lasna.reactscan.net/tx/0x906404470cea5d25ca788785ec94d669f5aeadde9b28642663677470f725b318) |
| Callback: the recipient is paid | Unichain Sepolia | [`0xd59a74563610dee6e21564e483d4eee157cfceaa4c042037d975c74cc7fc890a`](https://sepolia.uniscan.xyz/tx/0xd59a74563610dee6e21564e483d4eee157cfceaa4c042037d975c74cc7fc890a) |
| Reactive transaction: the hub reacts to the payout | Reactive Lasna | [`0x30da13cba217a6ce6cb919c9ae3c1a84709f6db38ba86444f4b9cd253238e31c`](https://lasna.reactscan.net/tx/0x30da13cba217a6ce6cb919c9ae3c1a84709f6db38ba86444f4b9cd253238e31c) |
| Callback: the escrow settles into the pool | Base Sepolia | [`0x999c26b3799959be733dd49ed9ff04abe43107a5aa77f1af64d40dbb304dd645`](https://sepolia.basescan.org/tx/0x999c26b3799959be733dd49ed9ff04abe43107a5aa77f1af64d40dbb304dd645) |

Contracts: hub on Lasna [`0x7dBD1bCac98A3Dc158A8851Ffc14B15992fFcC17`](https://lasna.reactscan.net/address/0x7dBD1bCac98A3Dc158A8851Ffc14B15992fFcC17); vaults on Base Sepolia [`0xAe8ba220d16442d7ea28741a4bA9f6cf3dd3a711`](https://sepolia.basescan.org/address/0xAe8ba220d16442d7ea28741a4bA9f6cf3dd3a711) and Unichain Sepolia [`0xd591CA4fC06735ac906361394432ad9975bCad34`](https://sepolia.uniscan.xyz/address/0xd591CA4fC06735ac906361394432ad9975bCad34); ERC-7683 resolvers on Base Sepolia [`0xe9A8D10AbcAaF6CEE10e0FdEDF8E2764f2B9A5ac`](https://sepolia.basescan.org/address/0xe9A8D10AbcAaF6CEE10e0FdEDF8E2764f2B9A5ac) and Unichain Sepolia [`0x7a0a4BF9708dc3338C7a3a2558Ee958Cc1858334`](https://sepolia.uniscan.xyz/address/0x7a0a4BF9708dc3338C7a3a2558Ee958Cc1858334).

Five more flows, each with its transactions on all three chains, are in [JUDGES.md](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md): held for finality, filled by an ERC-7683 solver, queued then paid, expired then refunded, and an LP deposit and withdrawal.

## Craft

- **85 tests in public CI**: end-to-end, unit, fuzz and invariants, against a simulated Reactive Network that enforces the 900k reactive gas cap and injects the callback sender the way the real proxy does. Worst-case `react()` uses about 536k gas.
- **Four bugs found by the test suite** and documented, including two that only the invariant runs surfaced.
- **One command** for a local three-chain devnet, one for a testnet deploy, and a latency harness that records all three transaction hashes for every order.

## Limits

Testnet only, unaudited. One token per route. The payout queue is strictly first-in first-out. The vaults do not move inventory between chains themselves: fees steer flow, and a route with only one-way demand ends with its liquidity on one chain. Each order costs the hub about 0.1 lREACT in reactions and callbacks, paid by the operator and not yet covered by the fee, so orders below 0.1 USDC are refused. The hub has to stay funded: Reactive Network delivers nothing to a contract in debt, and in the deployed build an order or LP deposit made while the hub is in that state cannot be recovered. Full list: [SECURITY.md](https://github.com/jerrymusaga/clearline/blob/main/docs/SECURITY.md#known-limitations).
