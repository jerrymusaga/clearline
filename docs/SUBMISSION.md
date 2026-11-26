# Clearline: if it happens there, it's paid here

**When something happens on one chain, Clearline pays on the other about a second later. A contract on Reactive Network decides; nothing off-chain sits in between.**

Track: **Every Second Counts** · [Live app](https://clearline-transfer.vercel.app) · [Repository](https://github.com/jerrymusaga/clearline) · Demo video: _link_ · [JUDGES.md: verify in two minutes](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md)

## The problem

Money that should move between chains *when something happens* (a deposit, a loan falling under its line, a price crossing a level, a result coming in) is moved today by a person pressing send or by a bot someone keeps running. Even plain transfers put something off-chain in the middle:

- **Intent bridges** are instant only where solvers show up. Solvers front their own inventory, integrate each route, and wait to be repaid; on Across a solver is repaid 30 to 61 minutes after a fill: the next repayment bundle (one every 31 minutes on Ethereum over 24 hours measured), then a 30-minute challenge window ([HubPool](https://etherscan.io/address/0xc186fA914353c44b2E33eBE05f21846F1048bEda#readContract), read by [harness/src/across.ts](https://github.com/jerrymusaga/clearline/blob/main/harness/src/across.ts)). Reactive's own analysis is that [new protocols struggle to attract solvers](https://blog.reactive.network/intents-solvers-and-borrowed-certainty/).
- **Circle's CCTP Fast Transfer** needs [about 8 seconds just for Circle to attest](https://developers.circle.com/cctp/required-block-confirmations) a transfer from Base or Unichain, then someone submits the mint.
- **Keepers and relayers** mean an off-chain key that has to stay online, be funded and be trusted.

## What Clearline does

Reactive contracts can see every chain and decide, but on their own they cannot hold money or pay on another chain. Clearline is the part that pays: escrows on Base Sepolia and Unichain Sepolia, a pool of USDC on each, and a hub on Reactive Lasna that has the other chain pay the moment a reactive contract says so, in that same Reactive transaction. It is three building blocks:

1. **Transfer.** Deposit on one chain; the hub sees it and the other chain's vault pays the recipient from its pool in the next Reactive block. Any order the pool holds back can be filled by a solver through an ERC-7683 resolver, repaid seconds later.
2. **Standing order.** USDC escrowed on one chain and released to the other by a condition contract on Reactive Network, which calls `release` from inside its own `react()`, or `refundRest` to end it. The payout can call the recipient with data, and a lock stops the owner pulling out before the result.
3. **Liquidity.** One pool across both chains, held as shares on the hub; LPs earn the route fee, and a withdrawal the chain cannot cover yet waits in line and is paid the moment liquidity arrives.

What runs on them, each measured on testnet:

- **Send:** a transfer, paid on the other chain 1–3 s after the origin block.
- **Rescue:** `RescueGuard` protects a Morpho Blue loan on Base with USDC its owner keeps on Unichain, and repaid it a median of **1.0 s** after the borrow that put it under its line, over 10 live rescues.
- **Pay when:** `EventTrigger` is a condition anyone can name with a rule instead of a contract. It paid on Base **1.2 s** after a real Chainlink ETH/USD update crossed an order's line, and **0.6 s** after a market resolved YES; a NO refunded the owner on Unichain.
- **Build:** a guide to writing your own condition, and the gas, loop, cron and reorg rules we learned writing three.

## Who uses it

| | What they do | What the speed is worth to them |
|---|---|---|
| Someone moving USDC | Signs once on the origin chain | Funds on the other chain 1–3 s after the origin block; Circle publishes [about 8 s just to attest](https://developers.circle.com/cctp/required-block-confirmations) a CCTP Fast Transfer from Base or Unichain, before the mint |
| A liquidity provider | Deposits on either chain and earns the fee | The fee for draining a chain rises in the same reaction that sees it run low, so the pool is not emptied at a stale price |
| A solver | Pays orders the pool holds back, from its own funds | Repaid on the origin 1 s after its fill by block timestamps, in the one recorded run. On Across a solver waits 30 to 61 minutes. Money waiting to be repaid is money that cannot fill the next order |
| An app or wallet on a newer chain | Sends its users through one contract | A route needs liquidity and nothing else: no solver network to recruit, no relayer to run |
| A borrower on Morpho Blue | Opens a standing order on another chain naming Rescue | Repaid from that chain 1 s after the event that broke the loan's line, in the recorded rescue; liquidation at an 86% LLTV costs about 4.38% of the debt repaid |
| A developer | Writes a condition contract on Reactive Network | Releases money held on one chain to another, paid in the same Reactive transaction the condition decides in |

## What one second buys

Measured on testnet over 100 orders: the destination paid **1–3 s after the origin block** in every one, by block timestamps anyone can check on the explorers. Watching from one machine through public RPCs, the payout was visible 3.08 s after the origin receipt and 5.47 s after pressing send (medians), which includes signing and submitting the transaction. The slowest took 35.94 s to show up through those RPCs; by block timestamps that order was paid 1 s after its origin block. Circle publishes about 8 s just to attest a Fast Transfer from Base or Unichain, before its mint is sent.

Reactive's previous version [made a block every ~7 seconds](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/), so a single Reactive block took nearly as long as CCTP Fast's best case. With Omni's ~1-second blocks and instant finality, a bridge with no off-chain parts becomes the fast option instead of the slow one. Fast blocks matter beyond the main loop too: a callback that goes unanswered is re-sent after 20 s, an unpaid order was refunded 11 s after its deadline in the recorded run, the instant budget refills every second, and a cron sweep runs only while something is in flight.

## Where it sits in the track

The track is for DeFi where reaction time matters, with every loop running from an event, through Reactive, to a callback. Its [announcement](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/) names four kinds of entry. Clearline is two of them.

- **"Withdrawal queues that settle the moment they can."** A payout the destination cannot cover waits in a first-in first-out queue and is paid by the transaction that brings liquidity back, whether that is an LP deposit or the settlement of an order going the other way. On testnet a queued payout was paid in [0xe2801b…685cc4](https://sepolia.uniscan.xyz/tx/0xe2801b385edb1d47c9b4228100f2ee0f8bdfaeb0043770b2cc4a92b7fc685cc4), the transaction that deposited the missing liquidity. LP withdrawals wait in a line of their own: one that Unichain Sepolia could not cover waited on the hub, and was paid 2 s after a transfer's escrow settled there and freed the liquidity ([0x8b2fdc…f58541](https://sepolia.uniscan.xyz/tx/0x8b2fdca42cffb12933ee6fbb4705fc3e484bfcdc81fd72c13f62fb3bedf58541), then [0x130173…1bf7e5](https://sepolia.uniscan.xyz/tx/0x1301734ec4b730154af3b44decb5019c76c9ab04cb423fe56f41f5a3721bf7e5)).
- **"Vaults that rebalance as conditions shift."** The two vaults are one pool, and the hub is the only contract that sees both. It reprices a route in the same reaction that sees its destination's inventory change: dearer into a chain that is running low, cheaper out of it. On testnet it requoted 8 times as liquidity left and returned, between 1 and 40 bps ([JUDGES.md, section 6](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md#6-fees-that-followed-inventory)). The vaults do not move funds between chains themselves; the fee is what brings flow back.

## Safety, stated up front

- **Instant only within a budget.** Each destination has a token bucket: 50 USDC, refilling at 0.5 USDC/s. Larger orders wait 60 s before payout. If an origin deposit were reorganized away after an instant payout, the most the pool could lose in a 60-second window is 50 + 0.5 × 60 = 80 USDC. Circle makes the same trade with its [Fast Transfer Allowance](https://across.to/blog/cctpv2); here the allowance belongs to LPs and is enforced on-chain.
- **Never both paid and refunded.** The destination is the single place that decides paid vs expired. An unpaid order is expired there and refunded in full on the origin without the user doing anything. Invariant-tested over tens of thousands of random multi-chain actions.
- **A reorg stops instant mode by itself.** If the origin has no escrow for an order the destination already paid, the origin vault says so, and the hub writes the loss off across all LP shares and makes every further order from that chain wait for finality. No one has to be watching.
- **A hub that goes quiet catches up.** Reactive Network delivers nothing to a contract in debt and does not deliver what it missed. Every vault event but two answers a hub callback, so the hub hears it again by asking again; the two that start something, a new order and a new LP deposit, can be emitted again by anyone. The invariant runs lose events and put the hub in debt at random. On testnet: an order the hub missed, announced in [0xc7cec9…ea1d66](https://sepolia.basescan.org/tx/0xc7cec99fa5097e6efffbc5cb5625d1a1def6728570e604ad4723b3b405ea1d66) and then paid.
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
| Origin event: `OrderOpened` | Base Sepolia | [`0xdf5ca19862057b3be586abe600c2844bb9064122bf995b274b6a00f3b6110166`](https://sepolia.basescan.org/tx/0xdf5ca19862057b3be586abe600c2844bb9064122bf995b274b6a00f3b6110166) |
| Reactive transaction: the hub's `react()` requests the payout | Reactive Lasna | [`0x0e0ed5ed889b6696631bdc547961effe5c20ee36b27122339ded2974afcda6d9`](https://lasna.reactscan.net/tx/0x0e0ed5ed889b6696631bdc547961effe5c20ee36b27122339ded2974afcda6d9) |
| Callback: the recipient is paid | Unichain Sepolia | [`0x27846cf65ea41934ad609b1a2aa8023249d138e427e0a450f7103d459720f8d2`](https://sepolia.uniscan.xyz/tx/0x27846cf65ea41934ad609b1a2aa8023249d138e427e0a450f7103d459720f8d2) |
| Reactive transaction: the hub reacts to the payout | Reactive Lasna | [`0x3415574655847c9749bcc7e6696ad762966a497e8da1516a274d04742e1b402c`](https://lasna.reactscan.net/tx/0x3415574655847c9749bcc7e6696ad762966a497e8da1516a274d04742e1b402c) |
| Callback: the escrow settles into the pool | Base Sepolia | [`0x21b77978f5f80fb11e71f6abeaac28331bcde9b333ee5302a2799fb5d8d77b47`](https://sepolia.basescan.org/tx/0x21b77978f5f80fb11e71f6abeaac28331bcde9b333ee5302a2799fb5d8d77b47) |

One rescue, from the event that broke a loan's line to its repayment on the other chain:

| step | chain | transaction |
|---|---|---|
| Origin event: a Morpho `Borrow` breaks the loan's line | Base Sepolia | [`0xabdb7a13d6b330a392a743f826c1c8d745286a7b1f9f331dcc9de526ed1d7293`](https://sepolia.basescan.org/tx/0xabdb7a13d6b330a392a743f826c1c8d745286a7b1f9f331dcc9de526ed1d7293) |
| Reactive transaction: the guard reacts and the hub releases, in one | Reactive Lasna | [`0x16ebf319ed6b5005a5be0b9f1f9cc630b3a5f9b7e89c98ec653fc8f1090f59fd`](https://lasna.reactscan.net/tx/0x16ebf319ed6b5005a5be0b9f1f9cc630b3a5f9b7e89c98ec653fc8f1090f59fd) |
| Callback: the loan is repaid | Base Sepolia | [`0xe3d7f79572e41ae40ece3e86ca77d3c7880561ad143fc8ccce0816e6e574ea34`](https://sepolia.basescan.org/tx/0xe3d7f79572e41ae40ece3e86ca77d3c7880561ad143fc8ccce0816e6e574ea34) |
| Callback: the reserve settles on Unichain | Unichain Sepolia | [`0x7e35d3ae329fb7808402981ff92ab562d0d371e20826ceebb20da1406ba89681`](https://sepolia.uniscan.xyz/tx/0x7e35d3ae329fb7808402981ff92ab562d0d371e20826ceebb20da1406ba89681) |

Contracts: hub on Lasna [`0x2CF487db192434d9f84e048d9e97d02c7693Ecd5`](https://lasna.reactscan.net/address/0x2CF487db192434d9f84e048d9e97d02c7693Ecd5); vaults on Base Sepolia [`0xAb713FfAEC50735438457ef7877eA38b2241a9A0`](https://sepolia.basescan.org/address/0xAb713FfAEC50735438457ef7877eA38b2241a9A0) and Unichain Sepolia [`0xD35f565A654A5336C03895C698a049a3D97C87f5`](https://sepolia.uniscan.xyz/address/0xD35f565A654A5336C03895C698a049a3D97C87f5); ERC-7683 resolvers on Base Sepolia [`0x1B0904de65906b1A8EC19888Ec8D53506B881127`](https://sepolia.basescan.org/address/0x1B0904de65906b1A8EC19888Ec8D53506B881127) and Unichain Sepolia [`0x0A45d982f1D071022056819d5f997b639E86b430`](https://sepolia.uniscan.xyz/address/0x0A45d982f1D071022056819d5f997b639E86b430).

Seven more flows, each with its transactions on all three chains, are in [JUDGES.md](https://github.com/jerrymusaga/clearline/blob/main/JUDGES.md): held for finality, filled by an ERC-7683 solver, missed by a hub in debt and announced again, expired then refunded, queued then paid, an LP withdrawal that waited for liquidity, and an LP deposit and withdrawal.

## Craft

- **201 tests in public CI**: end-to-end, unit, fuzz and invariants, against a simulated Reactive Network that enforces the 900k reactive gas cap and injects the callback sender the way the real proxy does. Worst-case `react()` uses about 668k (EventTrigger deciding eight orders and paying one) gas.
- **Four bugs found by the test suite** and documented, including two that only the invariant runs surfaced.
- **One command** for a local three-chain devnet, one for a testnet deploy, and a latency harness that records all three transaction hashes for every order.

## Limits

Testnet only, unaudited. One token per route. Rescue watches one Morpho market, up to 16 loans per guard and 50 USDC per rescue; between the guard's looks a price fall is only seen at the next one (see JUDGES.md, section 3), and the guard pays for its reactions from operator-funded lREACT. The payout queue is strictly first-in first-out. The vaults do not move inventory between chains themselves: fees steer flow, and a route with only one-way demand ends with its liquidity on one chain. Each order costs the hub about 0.1 lREACT in reactions and callbacks, paid by the operator and not yet covered by the fee, so orders below 0.1 USDC are refused. The hub has to stay funded: Reactive Network delivers nothing to a contract in debt, and an order or LP deposit made while the hub is in that state waits in the origin vault until the hub is paid up and someone announces it again. Full list: [SECURITY.md](https://github.com/jerrymusaga/clearline/blob/main/docs/SECURITY.md#known-limitations).
