# Clearline: instant routes with no off-chain parts

**USDC between Base Sepolia and Unichain Sepolia, paid on the destination 1–3 s after the origin block in all 54 measured orders, with nothing off-chain in between and the pool's worst-case loss capped on-chain.**

Track: **Every Second Counts** · [Live app](https://clearline-transfer.vercel.app) · [Repository](https://github.com/jerrymusaga/clearline) · Demo video: _link_ · [JUDGES.md: verify in two minutes](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md)

## The problem

A new chain, or an app on one, needs USDC to move in and out in seconds. Every option today puts something off-chain in the middle:

- **Intent bridges** are instant only where solvers show up. Solvers front their own inventory, integrate each route, and wait to be repaid; on Across a solver is repaid 30 to 61 minutes after a fill: the next repayment bundle (one every 31 minutes on Ethereum over 24 hours measured), then a 30-minute challenge window ([HubPool](https://etherscan.io/address/0xc186fA914353c44b2E33eBE05f21846F1048bEda#readContract), read by [harness/src/across.ts](https://github.com/jerrymusaga/clearline/blob/main/harness/src/across.ts)). Reactive's own analysis is that [new protocols struggle to attract solvers](https://blog.reactive.network/intents-solvers-and-borrowed-certainty/), so markets fragment into walled gardens with thinner liquidity and worse prices.
- **Circle's CCTP Fast Transfer** needs [about 8 seconds just for Circle to attest](https://developers.circle.com/cctp/required-block-confirmations) a transfer from Base or Unichain (20 from Ethereum), then someone submits the mint on the destination. It relies on Circle's attester and exists only where Circle supports the chain.
- **Running your own relayer** means an off-chain key that has to stay online and be trusted.

## What Clearline does

A route is **two vaults and one reactive contract**. A user deposits on chain A. The hub, a reactive contract on Reactive Network, sees the deposit and tells the vault on chain B to pay the recipient from pooled liquidity, in the next Reactive block. The deposit then settles into the pool on chain A. Liquidity providers earn the fee: 5 bps while the pool is balanced, between 1 and 40 bps as it tilts.

Launching a route needs only liquidity: no solver network, relayer or attester. `script/deploy.sh` deploys one from two token addresses.

**Standing orders** turn the route into something other contracts can use. A standing order is USDC escrowed on one chain that names a condition contract on Reactive Network, the only contract that can release it. When the condition holds, it calls `release` on the hub from inside its own `react()`, and the destination pays in that same Reactive transaction, optionally calling the recipient with data.

**Rescue** is the first condition: it protects a Morpho Blue loan on Base Sepolia with USDC its owner keeps on Unichain Sepolia. When the loan's health falls under the owner's line, the guard releases what brings it back to the target, and the receiver on Base repays the loan inside the payout. It is the track's stop-loss idea applied to a loan, across chains.

## Who uses it

| | What they do | What the speed is worth to them |
|---|---|---|
| Someone moving USDC | Signs once on the origin chain | Funds on the other chain 1–3 s after the origin block; Circle publishes [about 8 s just to attest](https://developers.circle.com/cctp/required-block-confirmations) a CCTP Fast Transfer from Base or Unichain, before the mint |
| A liquidity provider | Deposits on either chain and earns the fee | The fee for draining a chain rises in the same reaction that sees it run low, so the pool is not emptied at a stale price |
| A solver | Pays orders the pool holds back, from its own funds | Repaid on the origin 2 s after its fill by block timestamps, in the one recorded run. On Across a solver waits 30 to 61 minutes. Money waiting to be repaid is money that cannot fill the next order |
| An app or wallet on a newer chain | Sends its users through one contract | A route needs liquidity and nothing else: no solver network to recruit, no relayer to run |
| A borrower on Morpho Blue | Opens a standing order on another chain naming Rescue | Repaid from that chain 2 s after the event that broke the loan's line, in the recorded rescue; liquidation at an 86% LLTV costs about 4.38% of the debt repaid |
| A developer | Writes a condition contract on Reactive Network | Releases money held on one chain to another, paid in the same Reactive transaction the condition decides in |

## What one second buys

Measured on testnet over 54 orders: the destination paid **1–3 s after the origin block** in every one, by block timestamps anyone can check on the explorers. Watching from one machine through public RPCs, the payout was visible 2.78 s after the origin receipt and 6.50 s after pressing send (medians), which includes signing and submitting the transaction. The slowest took 11.37 s to show up through those RPCs; by block timestamps that order was paid 1 s after its origin block. Circle publishes about 8 s just to attest a Fast Transfer from Base or Unichain, before its mint is sent.

Reactive's previous version [made a block every ~7 seconds](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/), so a single Reactive block took nearly as long as CCTP Fast's best case. With Omni's ~1-second blocks and instant finality, a bridge with no off-chain parts becomes the fast option instead of the slow one. Fast blocks matter beyond the main loop too: a callback that goes unanswered is re-sent after 20 s, an unpaid order was refunded 13 s after its deadline in the recorded run, the instant budget refills every second, and a cron sweep runs only while something is in flight.

## Where it sits in the track

The track is for DeFi where reaction time matters, with every loop running from an event, through Reactive, to a callback. Its [announcement](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/) names four kinds of entry. Clearline is two of them.

- **"Withdrawal queues that settle the moment they can."** A payout the destination cannot cover waits in a first-in first-out queue and is paid by the transaction that brings liquidity back, whether that is an LP deposit or the settlement of an order going the other way. On testnet a queued payout was paid in [0x9b9676…92abfe](https://sepolia.uniscan.xyz/tx/0x9b9676fdf15a275e1f3a02342a7825540c7026629fa1275bf73d404a8792abfe), the transaction that deposited the missing liquidity. LP withdrawals take the same path: one requested on Base Sepolia ([0xc7deba…c7dc7a](https://sepolia.basescan.org/tx/0xc7deba091b63d1bca74d9b300779556c8d68508c6c66fc58222e0765e7c7dc7a)) was approved by the hub and paid 2 s later ([0x011787…59f089](https://sepolia.basescan.org/tx/0x011787ac355297840a5b25c3d2d9e1b731ffc6263fe2863e89d77abbe659f089)).
- **"Vaults that rebalance as conditions shift."** The two vaults are one pool, and the hub is the only contract that sees both. It reprices a route in the same reaction that sees its destination's inventory change: dearer into a chain that is running low, cheaper out of it. On testnet it requoted 4 times as liquidity left and returned, between 1 and 40 bps ([JUDGES.md, section 6](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md#6-fees-that-followed-inventory)). The vaults do not move funds between chains themselves; the fee is what brings flow back.

## Safety, stated up front

- **Instant only within a budget.** Each destination has a token bucket: 50 USDC, refilling at 0.5 USDC/s. Larger orders wait 60 s before payout. If an origin deposit were reorganized away after an instant payout, the most the pool could lose in a 60-second window is 50 + 0.5 × 60 = 80 USDC. Circle makes the same trade with its [Fast Transfer Allowance](https://across.to/blog/cctpv2); here the allowance belongs to LPs and is enforced on-chain.
- **Never both paid and refunded.** The destination is the single place that decides paid vs expired. An unpaid order is expired there and refunded in full on the origin without the user doing anything. Invariant-tested over tens of thousands of random multi-chain actions.
- **A reorg stops instant mode by itself.** If the origin has no escrow for an order the destination already paid, the origin vault says so, and the hub writes the loss off across all LP shares and makes every further order from that chain wait for finality. No one has to be watching.
- **A hub that goes quiet catches up.** Reactive Network delivers nothing to a contract in debt and does not deliver what it missed. Every vault event but two answers a hub callback, so the hub hears it again by asking again; the two that start something, a new order and a new LP deposit, can be emitted again by anyone. The invariant runs lose events and put the hub in debt at random.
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
| Origin event: `OrderOpened` | Base Sepolia | [`0xd5bd4b7e6a1d2679e8c9874a85c02fdd1a1c367037c5f2a70ed817ce1bfd737b`](https://sepolia.basescan.org/tx/0xd5bd4b7e6a1d2679e8c9874a85c02fdd1a1c367037c5f2a70ed817ce1bfd737b) |
| Reactive transaction: the hub's `react()` requests the payout | Reactive Lasna | [`0x95941e7a2209b5b009f45ca3fd006e4e2acd7d74318101d5ae119dbde6d6c572`](https://lasna.reactscan.net/tx/0x95941e7a2209b5b009f45ca3fd006e4e2acd7d74318101d5ae119dbde6d6c572) |
| Callback: the recipient is paid | Unichain Sepolia | [`0x774537a8cb9385ebb8cffdf49c7108071e4be2d1b89950547cbf523603347d6e`](https://sepolia.uniscan.xyz/tx/0x774537a8cb9385ebb8cffdf49c7108071e4be2d1b89950547cbf523603347d6e) |
| Reactive transaction: the hub reacts to the payout | Reactive Lasna | [`0xdf8d550e7143d162bb12f2624ee81573551fa6fb25dd157e713fe3cec9d3cbc1`](https://lasna.reactscan.net/tx/0xdf8d550e7143d162bb12f2624ee81573551fa6fb25dd157e713fe3cec9d3cbc1) |
| Callback: the escrow settles into the pool | Base Sepolia | [`0x9c9e3d97f42dbc8ae8f2d9fc50f74df9ea2487157ccf3f67df272f2c4897620a`](https://sepolia.basescan.org/tx/0x9c9e3d97f42dbc8ae8f2d9fc50f74df9ea2487157ccf3f67df272f2c4897620a) |

One rescue, from the event that broke a loan's line to its repayment on the other chain:

| step | chain | transaction |
|---|---|---|
| Origin event: a Morpho `Borrow` breaks the loan's line | Base Sepolia | [`0x24146e209da702c00a0c4fab3a3cc709d565f62059483f1f39731978493eeb42`](https://sepolia.basescan.org/tx/0x24146e209da702c00a0c4fab3a3cc709d565f62059483f1f39731978493eeb42) |
| Reactive transaction: the guard reacts and the hub releases, in one | Reactive Lasna | [`0x74670e9ff5b6ef9b8c9d458b75f42e81f0bd76ffd746db1149ed0f4f25c749c0`](https://lasna.reactscan.net/tx/0x74670e9ff5b6ef9b8c9d458b75f42e81f0bd76ffd746db1149ed0f4f25c749c0) |
| Callback: the loan is repaid | Base Sepolia | [`0xc42ba7dc8508f159bf3422646450b10348d0d08da5ada703fa0c8544d46d2a96`](https://sepolia.basescan.org/tx/0xc42ba7dc8508f159bf3422646450b10348d0d08da5ada703fa0c8544d46d2a96) |
| Callback: the reserve settles on Unichain | Unichain Sepolia | [`0xe4299587a8cace449c69b7ba0be673d1deeb8bab784f215977a0413ee6615f03`](https://sepolia.uniscan.xyz/tx/0xe4299587a8cace449c69b7ba0be673d1deeb8bab784f215977a0413ee6615f03) |

Contracts: hub on Lasna [`0x92dB46167E544B2ae10e3666F0ec459070430aC7`](https://lasna.reactscan.net/address/0x92dB46167E544B2ae10e3666F0ec459070430aC7); vaults on Base Sepolia [`0x61853f5138A90c2CEEccB7840e656B313e47B16f`](https://sepolia.basescan.org/address/0x61853f5138A90c2CEEccB7840e656B313e47B16f) and Unichain Sepolia [`0x2576eC2e40D7682A9463F248501e863d3C19455E`](https://sepolia.uniscan.xyz/address/0x2576eC2e40D7682A9463F248501e863d3C19455E); ERC-7683 resolvers on Base Sepolia [`0x81F5F12F84e2aa5d0A55D97719E06171581513cF`](https://sepolia.basescan.org/address/0x81F5F12F84e2aa5d0A55D97719E06171581513cF) and Unichain Sepolia [`0xEB7F0C0bFC7Eb3aafCd97Aa3E79Cf23Bd1669507`](https://sepolia.uniscan.xyz/address/0xEB7F0C0bFC7Eb3aafCd97Aa3E79Cf23Bd1669507).

Five more flows, each with its transactions on all three chains, are in [JUDGES.md](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md): held for finality, filled by an ERC-7683 solver, expired then refunded, queued then paid, and an LP deposit and withdrawal.

## Craft

- **142 tests in public CI**: end-to-end, unit, fuzz and invariants, against a simulated Reactive Network that enforces the 900k reactive gas cap and injects the callback sender the way the real proxy does. Worst-case `react()` uses about 521k gas.
- **Four bugs found by the test suite** and documented, including two that only the invariant runs surfaced.
- **One command** for a local three-chain devnet, one for a testnet deploy, and a latency harness that records all three transaction hashes for every order.

## Limits

Testnet only, unaudited. One token per route. Rescue watches one Morpho market, up to 16 loans per guard and 50 USDC per rescue; between the guard's looks a price fall is only seen at the next one (see JUDGES.md, section 3), and the guard pays for its reactions from operator-funded lREACT. The payout queue is strictly first-in first-out. The vaults do not move inventory between chains themselves: fees steer flow, and a route with only one-way demand ends with its liquidity on one chain. Each order costs the hub about 0.1 lREACT in reactions and callbacks, paid by the operator and not yet covered by the fee, so orders below 0.1 USDC are refused. The hub has to stay funded: Reactive Network delivers nothing to a contract in debt, and an order or LP deposit made while the hub is in that state waits in the origin vault until the hub is paid up and someone announces it again. Full list: [SECURITY.md](https://github.com/jerrymusaga/clearline/blob/main/docs/SECURITY.md#known-limitations).
