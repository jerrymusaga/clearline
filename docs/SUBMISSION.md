# Clearline: instant routes with no off-chain parts

**USDC between Base Sepolia and Unichain Sepolia, paid on the destination 1–3 s after the origin block in all 60 measured orders, with nothing off-chain in between and the pool's worst-case loss capped on-chain.**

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
| A solver | Pays orders the pool holds back, from its own funds | Repaid on the origin 1 s after its fill by block timestamps, in the one recorded run. On Across a solver waits 30 to 61 minutes. Money waiting to be repaid is money that cannot fill the next order |
| An app or wallet on a newer chain | Sends its users through one contract | A route needs liquidity and nothing else: no solver network to recruit, no relayer to run |
| A borrower on Morpho Blue | Opens a standing order on another chain naming Rescue | Repaid from that chain 2 s after the event that broke the loan's line, in the recorded rescue; liquidation at an 86% LLTV costs about 4.38% of the debt repaid |
| A developer | Writes a condition contract on Reactive Network | Releases money held on one chain to another, paid in the same Reactive transaction the condition decides in |

## What one second buys

Measured on testnet over 60 orders: the destination paid **1–3 s after the origin block** in every one, by block timestamps anyone can check on the explorers. Watching from one machine through public RPCs, the payout was visible 2.72 s after the origin receipt and 5.93 s after pressing send (medians), which includes signing and submitting the transaction. The slowest took 18.47 s to show up through those RPCs; by block timestamps that order was paid 2 s after its origin block. Circle publishes about 8 s just to attest a Fast Transfer from Base or Unichain, before its mint is sent.

Reactive's previous version [made a block every ~7 seconds](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/), so a single Reactive block took nearly as long as CCTP Fast's best case. With Omni's ~1-second blocks and instant finality, a bridge with no off-chain parts becomes the fast option instead of the slow one. Fast blocks matter beyond the main loop too: a callback that goes unanswered is re-sent after 20 s, an unpaid order was refunded 11 s after its deadline in the recorded run, the instant budget refills every second, and a cron sweep runs only while something is in flight.

## Where it sits in the track

The track is for DeFi where reaction time matters, with every loop running from an event, through Reactive, to a callback. Its [announcement](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/) names four kinds of entry. Clearline is two of them.

- **"Withdrawal queues that settle the moment they can."** A payout the destination cannot cover waits in a first-in first-out queue and is paid by the transaction that brings liquidity back, whether that is an LP deposit or the settlement of an order going the other way. On testnet a queued payout was paid in [0xd57970…26576c](https://sepolia.uniscan.xyz/tx/0xd57970e4fffe5a88471cc4fa0f51eee09988fad80c7e7721da7eaab97726576c), the transaction that deposited the missing liquidity. LP withdrawals wait in a line of their own: one that Unichain Sepolia could not cover waited on the hub, and was paid 2 s after a transfer's escrow settled there and freed the liquidity ([0x59700d…d80fd4](https://sepolia.uniscan.xyz/tx/0x59700d0bfea63a462f4c19edd030ee023e361157dd8a1582cd8deec704d80fd4), then [0x7f99c5…5a21f1](https://sepolia.uniscan.xyz/tx/0x7f99c5e259e18bbaca7c1e99cc08166778a1d77b2293143c85619cf90c5a21f1)).
- **"Vaults that rebalance as conditions shift."** The two vaults are one pool, and the hub is the only contract that sees both. It reprices a route in the same reaction that sees its destination's inventory change: dearer into a chain that is running low, cheaper out of it. On testnet it requoted 12 times as liquidity left and returned, between 1 and 40 bps ([JUDGES.md, section 6](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md#6-fees-that-followed-inventory)). The vaults do not move funds between chains themselves; the fee is what brings flow back.

## Safety, stated up front

- **Instant only within a budget.** Each destination has a token bucket: 50 USDC, refilling at 0.5 USDC/s. Larger orders wait 60 s before payout. If an origin deposit were reorganized away after an instant payout, the most the pool could lose in a 60-second window is 50 + 0.5 × 60 = 80 USDC. Circle makes the same trade with its [Fast Transfer Allowance](https://across.to/blog/cctpv2); here the allowance belongs to LPs and is enforced on-chain.
- **Never both paid and refunded.** The destination is the single place that decides paid vs expired. An unpaid order is expired there and refunded in full on the origin without the user doing anything. Invariant-tested over tens of thousands of random multi-chain actions.
- **A reorg stops instant mode by itself.** If the origin has no escrow for an order the destination already paid, the origin vault says so, and the hub writes the loss off across all LP shares and makes every further order from that chain wait for finality. No one has to be watching.
- **A hub that goes quiet catches up.** Reactive Network delivers nothing to a contract in debt and does not deliver what it missed. Every vault event but two answers a hub callback, so the hub hears it again by asking again; the two that start something, a new order and a new LP deposit, can be emitted again by anyone. The invariant runs lose events and put the hub in debt at random. On testnet: an order the hub missed, announced in [0x56b2ef…7db537](https://sepolia.basescan.org/tx/0x56b2ef7de601d43ee1d0103dcf7493b703a8f78932b89b2062eb5689457db537) and then paid.
- **Users first, and no free bridge for LPs.** LPs cannot withdraw liquidity promised to pending orders. A withdrawal pays the fee of a transfer into that chain, so depositing on one chain and withdrawing on the other costs what a transfer costs. A withdrawal the chain cannot cover yet waits in a first-come, first-served line, and the LP sets the most fee they accept.
- **Nothing is paid against money that is gone.** After the finality delay, the hub asks the origin whether a held order's escrow, a standing order's reserve or an LP deposit is still there, and pays against it only if it is.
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
| Origin event: `OrderOpened` | Base Sepolia | [`0xfcbb3050dfc594d40d34a343bdaadcc561bcb379f473a2b7a178eb3517996c10`](https://sepolia.basescan.org/tx/0xfcbb3050dfc594d40d34a343bdaadcc561bcb379f473a2b7a178eb3517996c10) |
| Reactive transaction: the hub's `react()` requests the payout | Reactive Lasna | [`0x0faa94f4fca100430ce2748592abc392ff085f05620043fc18151c734ce8ac87`](https://lasna.reactscan.net/tx/0x0faa94f4fca100430ce2748592abc392ff085f05620043fc18151c734ce8ac87) |
| Callback: the recipient is paid | Unichain Sepolia | [`0x076376f5e4330ae5e8af911ef39ae60ccddb3877ddfd36da0a587b75bf7ba5c0`](https://sepolia.uniscan.xyz/tx/0x076376f5e4330ae5e8af911ef39ae60ccddb3877ddfd36da0a587b75bf7ba5c0) |
| Reactive transaction: the hub reacts to the payout | Reactive Lasna | [`0x959c9efbac18de4237bf860809cb99c4fc4d571b9c7ebac169cecd64fc5fdf74`](https://lasna.reactscan.net/tx/0x959c9efbac18de4237bf860809cb99c4fc4d571b9c7ebac169cecd64fc5fdf74) |
| Callback: the escrow settles into the pool | Base Sepolia | [`0x76a7348578e4313cb51d92a513e20c35aa0ece2a8c474a4dd96a1f016c22bf56`](https://sepolia.basescan.org/tx/0x76a7348578e4313cb51d92a513e20c35aa0ece2a8c474a4dd96a1f016c22bf56) |

One rescue, from the event that broke a loan's line to its repayment on the other chain:

| step | chain | transaction |
|---|---|---|
| Origin event: a Morpho `Borrow` breaks the loan's line | Base Sepolia | [`0x94a9bf9ee48b2ce199609097c62248312f2b4c827fbb8654154ac69e520aa088`](https://sepolia.basescan.org/tx/0x94a9bf9ee48b2ce199609097c62248312f2b4c827fbb8654154ac69e520aa088) |
| Reactive transaction: the guard reacts and the hub releases, in one | Reactive Lasna | [`0x00b7ede19778ce71177897a3e500e803ed1dae23f611f7308b143b7dd93fc490`](https://lasna.reactscan.net/tx/0x00b7ede19778ce71177897a3e500e803ed1dae23f611f7308b143b7dd93fc490) |
| Callback: the loan is repaid | Base Sepolia | [`0xe594ce9dfa6eb2007b7a29a11dfe158674fc42abb161571f7f57d26d8bc3a56b`](https://sepolia.basescan.org/tx/0xe594ce9dfa6eb2007b7a29a11dfe158674fc42abb161571f7f57d26d8bc3a56b) |
| Callback: the reserve settles on Unichain | Unichain Sepolia | [`0x0046de774da85c4f58cdca3338aa6a65351a696c93738fa309bb0fbda1704932`](https://sepolia.uniscan.xyz/tx/0x0046de774da85c4f58cdca3338aa6a65351a696c93738fa309bb0fbda1704932) |

Contracts: hub on Lasna [`0xfca0BdB6E2C0DCFF3b133A5A2Aa9138C87B9BD42`](https://lasna.reactscan.net/address/0xfca0BdB6E2C0DCFF3b133A5A2Aa9138C87B9BD42); vaults on Base Sepolia [`0x50FC02124386EfDc9A1bD4E39D9ca8bB27A9cce4`](https://sepolia.basescan.org/address/0x50FC02124386EfDc9A1bD4E39D9ca8bB27A9cce4) and Unichain Sepolia [`0x0240fE44B5CcFCef5A06E3dEbD4B5C57d79F9a92`](https://sepolia.uniscan.xyz/address/0x0240fE44B5CcFCef5A06E3dEbD4B5C57d79F9a92); ERC-7683 resolvers on Base Sepolia [`0x7F928B155797947cB2E6754d0Bb8dD1babdE19bB`](https://sepolia.basescan.org/address/0x7F928B155797947cB2E6754d0Bb8dD1babdE19bB) and Unichain Sepolia [`0xc23fD520D66c53eBAAc4C750cA862D6b99E7b243`](https://sepolia.uniscan.xyz/address/0xc23fD520D66c53eBAAc4C750cA862D6b99E7b243).

Seven more flows, each with its transactions on all three chains, are in [JUDGES.md](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md): held for finality, filled by an ERC-7683 solver, missed by a hub in debt and announced again, expired then refunded, queued then paid, an LP withdrawal that waited for liquidity, and an LP deposit and withdrawal.

## Craft

- **167 tests in public CI**: end-to-end, unit, fuzz and invariants, against a simulated Reactive Network that enforces the 900k reactive gas cap and injects the callback sender the way the real proxy does. Worst-case `react()` uses about 478k gas.
- **Four bugs found by the test suite** and documented, including two that only the invariant runs surfaced.
- **One command** for a local three-chain devnet, one for a testnet deploy, and a latency harness that records all three transaction hashes for every order.

## Limits

Testnet only, unaudited. One token per route. Rescue watches one Morpho market, up to 16 loans per guard and 50 USDC per rescue; between the guard's looks a price fall is only seen at the next one (see JUDGES.md, section 3), and the guard pays for its reactions from operator-funded lREACT. The payout queue is strictly first-in first-out. The vaults do not move inventory between chains themselves: fees steer flow, and a route with only one-way demand ends with its liquidity on one chain. Each order costs the hub about 0.1 lREACT in reactions and callbacks, paid by the operator and not yet covered by the fee, so orders below 0.1 USDC are refused. The hub has to stay funded: Reactive Network delivers nothing to a contract in debt, and an order or LP deposit made while the hub is in that state waits in the origin vault until the hub is paid up and someone announces it again. Full list: [SECURITY.md](https://github.com/jerrymusaga/clearline/blob/main/docs/SECURITY.md#known-limitations).
