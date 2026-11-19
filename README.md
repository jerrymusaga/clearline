# Clearline

[![ci](https://github.com/jerrymusaga/clearline/actions/workflows/ci.yml/badge.svg)](https://github.com/jerrymusaga/clearline/actions/workflows/ci.yml)

**USDC from Base Sepolia to Unichain Sepolia (and back), paid on the destination about two seconds after the origin block, with nothing off-chain in between.**

**And money that waits for a condition: a standing order holds USDC on one chain until a contract of yours on Reactive Network releases it to the other, paid in that same Reactive transaction. [Rescue](#standing-orders-and-rescue), the first one, repaid a Morpho loan on Base with USDC from Unichain 2 seconds after the borrow that broke its line.**

**Live app: [clearline-transfer.vercel.app](https://clearline-transfer.vercel.app).** Send test USDC from your own wallet
and watch the clock, protect a loan on [Rescue](https://clearline-transfer.vercel.app/rescue), or open
[Proof](https://clearline-transfer.vercel.app/results#verify), where the latest transfers are read live from the chains
and your browser can check every timed transfer against them.

[![Clearline's home page: a real testnet transfer paid 2 s after its origin block, beside the ~8 s Circle publishes just to attest a CCTP Fast Transfer](web/src/app/opengraph-image.png)](https://clearline-transfer.vercel.app)

No solver, relayer, attester or keeper is needed: a reactive contract on Reactive Network is the only
component between the two chains.

**Judges:** [JUDGES.md](JUDGES.md) verifies everything in two minutes. The DoraHacks write-up is [docs/SUBMISSION.md](docs/SUBMISSION.md).
The web app's source (send, rescue, proof, build, pool) is in [web/](web/).

Built for the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon/detail), track **Every Second Counts**.
Of the four kinds of entry the [track's announcement](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/)
names, Clearline is two: "withdrawal queues that settle the moment they can" (the payout queue and LP
withdrawals) and "vaults that rebalance as conditions shift" (the hub reprices each route as the pool's
inventory moves, so that flow rebalances it). Rescue is the announcement's stop-loss idea applied to a loan,
across chains: when a loan's health crosses its owner's line, money on the other chain repays it.

```
 Base Sepolia                     Reactive Lasna                      Unichain Sepolia
 ────────────                     ──────────────                      ────────────────
 user ── open(100 USDC) ──► OrderOpened ──► ClearlineHub.react()
                                            │ within instant budget?
                                            └─ requestCallback ──────► ClearlineSpoke.deliver()
                                                                       recipient paid 99.95 USDC
                                            ◄── Delivered ─────────────┘
 ClearlineSpoke.settle() ◄── requestCallback
 escrow joins LP liquidity
```

The user feels one loop: **origin event → Reactive → destination callback**.

Orders the pool will not pay at once (over its instant budget, or more than it holds) are open to any
solver through an [ERC-7683](https://eips.ethereum.org/EIPS/eip-7683) resolver. The solver pays the
recipient and the hub repays it from the origin escrow two hops later: seconds, where solver networks
usually wait for a batch and a challenge window.

## Why this needs Reactive (and what it replaces)

Moving value between chains needs someone to notice an event on chain A and act on chain B. Today
that someone is off-chain:

| Approach | Who acts on the destination | Time to funds |
|---|---|---|
| Intent bridges (Across, etc.) | a solver fronting its own inventory, repaid later through an optimistic settlement layer | seconds for the user; the solver is repaid 30 to 61 minutes later: the next bundle (one every ~31 min), then a 30-minute challenge window, [read from Across's HubPool on mainnet](harness/src/across.ts) |
| CCTP Fast Transfer | Circle's attestation service, then someone submits the mint | [about 8 s to attest from Base or Unichain](https://developers.circle.com/cctp/required-block-confirmations), then the mint |
| **Clearline** | **the hub contract on Reactive Network** | **~1 Reactive block + 1 destination block** |

Remove Reactive from Clearline and you need a relayer network, a solver network or an attester. With
Reactive Omni (CometBFT, ~1 s blocks, instant finality), the reactive contract is fast enough to be the
whole bridge, and anyone can open a route with nothing but liquidity providers.

## What it does

- **Instant path.** An order within the destination's instant budget is paid on the destination in the
  next Reactive block. The escrow is then released into the pool on the origin.
- **Finality-delayed path.** Orders above the budget wait `finalityDelay` before delivery. The budget is
  a token bucket per destination: it caps how much the pool can lose if an origin deposit is reorganized
  away after being paid. This is the same trade Circle makes with its Fast Transfer Allowance, but owned
  by LPs, on-chain and rate-limited. See [docs/SECURITY.md](docs/SECURITY.md).
- **Queue.** If the destination is short of liquidity, the payout waits in a FIFO queue and is paid the
  moment liquidity returns (an LP deposit, or the settlement of an order going the other way).
- **Expiry and refund.** Every order has a deadline (a timestamp; Base Sepolia makes a block every 200 ms).
  The destination never pays after it; an unpaid order is expired there and refunded in full on the origin.
  The destination is the single place that decides paid vs expired, so an order can never be both.
- **Self-healing.** A cron subscription, active only while something is in flight, re-sends any callback
  that was not acknowledged, releases delayed orders, expires late ones and nudges queued payouts. Every
  callback is idempotent.
- **A hub that goes quiet catches up.** Reactive Network delivers nothing to a contract in debt, and does
  not deliver what it missed once the debt is paid. Every spoke event but two answers a hub callback, so
  the hub hears it again by asking again. The two that start something, a new order and a new LP deposit,
  can be emitted again by anyone (`announce`, `announceDeposit`); the hub ignores an order it already
  tracks, credits a deposit once, and keeps its books exact in whatever order things arrive.
- **One signature, one transaction.** `openWithPermit` takes an EIP-2612 signature, so bridging USDC
  needs no separate approval.
- **Fees that follow inventory.** The hub knows each chain's free liquidity, so it prices each route by how
  scarce its destination is: five tiers, from 1 bps when the destination holds far more than its share to
  40 bps when it is nearly empty. It requotes on the order that moves the balance, before that order is
  even paid, and only once the ratio is 5% past a tier boundary so a pool sitting on a boundary does not
  pay for a callback per order. `openAtLeast` lets a user bound the fee they accept.
- **A reorg turns instant mode off.** If the origin has no escrow for an order the destination already
  paid, the origin spoke reports it instead of reverting. The hub writes the loss off across all shares at
  once and makes every further order from that chain wait `finalityDelay` until the owner resumes it.
- **Open to solvers, repaid in seconds.** `fill(order, repayTo)` on the destination lets anyone pay an
  order the pool has not paid yet and name where to be repaid. The destination stays the one place that
  decides paid vs expired, so once a fill lands the escrow can only go to that solver. The hub reacts to
  the fill and has the origin release the escrow, fee included. No bundle, no challenge period, no claim
  transaction.
- **ERC-7683 resolver.** [`ClearlineResolver`](src/erc7683/ClearlineResolver.sol) implements the current
  resolver draft of the standard: `resolve(payload)` returns the fill as a `Call` step with what it
  spends, its deadline and its revert policy, the repayment as an `ERC20` payment with an
  `estimatedDelaySeconds` of 15, and the two things it cannot check from the destination as named
  assumptions. The payload is the data of the origin's `OrderOpened` log. [`harness/src/solver.ts`](harness/src/solver.ts)
  is a solver that knows only the resolver's address and fills orders with it.
- **Liquidity providers.** LPs deposit on either chain and earn the fee (5 bps by default). Shares live on
  the hub, the only contract that sees the pool's inventory on both chains at once. Withdrawals are approved
  only against liquidity that is not promised to pending orders. Users always come first: an LP payout that
  user flow overtakes is cancelled after 10 minutes and the shares returned.

## Standing orders and Rescue

A standing order is USDC escrowed in the vault on its origin chain. It names one condition contract on
Reactive Network, the only contract that can release it, and a recipient on the other chain.

```
 Base Sepolia                       Reactive Lasna                         Unichain Sepolia
 ────────────                       ──────────────                         ────────────────
                                    ClearlineHub ◄─── StandingOpened ───── openStanding(reserve)
                                      └─ RescueGuard.onArmed()
 Morpho Borrow / ETH/USD ─────────► RescueGuard.react(): under the line?
                                      └─ ClearlineHub.release()  (same transaction)
 deliverWithData() ◄─── requestCallback
 RescueReceiver repays the loan
 Delivered ───────────────────────► ClearlineHub ─── requestCallback ────► settleRelease()
```

- **Open.** The owner calls `openStanding(dstChainId, recipient, amount, condition, conditionData, payoutData)`
  on the origin vault. The hub starts tracking it and calls the condition's `onArmed`.
- **Release.** From inside its own `react()`, the condition calls `hub.release(standingId, amount)`, and the
  payout callback goes out in that same Lasna transaction. A release is allowed once the escrow is final
  (`finalityDelay` after arming), so it needs no instant budget. Each part travels as an order solvers cannot fill.
- **Pay and call.** With payout data, the destination vault pays the recipient and then calls
  `onClearlinePayout(orderId, amount, data)` with up to 300,000 gas; the payment stands even if that call
  reverts. A part the destination cannot pay within 5 minutes returns to the order.
- **Cancel.** The owner calls `cancelStanding`, and whatever was never released is refunded.

**Rescue** ([src/rescue/](src/rescue/)) is the first condition. `RescueGuard` keeps its own copy of a Morpho
Blue market from the market's events, and of Chainlink's ETH/USD, and computes each protected loan's health
the way Morpho does. When a loan falls under its owner's line, it releases what brings the loan back to its
target, gross of Clearline's fee, and `RescueReceiver` on Base repays the loan inside the payout's
transaction. The market is WETH/USDC on Morpho Blue's own Base Sepolia deployment, at an 86% LLTV, priced by
an oracle from Morpho's factory on Chainlink ETH/USD.

The first rescue on testnet, by Base block timestamps:

| Step | Chain | Transaction |
|---|---|---|
| A borrow takes the loan's health from 1.38 to 1.29, under its 1.30 line | Base Sepolia | [`0x24146e20…eb42`](https://sepolia.basescan.org/tx/0x24146e209da702c00a0c4fab3a3cc709d565f62059483f1f39731978493eeb42) |
| The guard reacts and the hub releases, in one transaction | Reactive Lasna | [`0x74670e9f…49c0`](https://lasna.reactscan.net/tx/0x74670e9ff5b6ef9b8c9d458b75f42e81f0bd76ffd746db1149ed0f4f25c749c0) |
| 2 s after the borrow, the receiver repays 1.617392 USDC and health is back at 1.45 | Base Sepolia | [`0xc42ba7dc…2a96`](https://sepolia.basescan.org/tx/0xc42ba7dc8508f159bf3422646450b10348d0d08da5ada703fa0c8544d46d2a96) |
| The released part settles from the reserve on Unichain | Unichain Sepolia | [`0xe4299587…5f03`](https://sepolia.uniscan.xyz/tx/0xe4299587a8cace449c69b7ba0be673d1deeb8bab784f215977a0413ee6615f03) |

**What watching costs.** Every event a reactive contract hears is a reaction it pays for. The first guard
reacted to every ETH/USD update, 195 in 13.5 hours at 0.0145 lREACT each, and ran out: 5.3 lREACT a day.
The guard now follows every update only while a loan is within 10% of its line, looks at the price about
every 18 minutes (Cron1000) within 25%, and about every 3 hours (Cron10000) further away. A borrow or a
collateral withdrawal wakes it at once. Over its first 20 hours resting it spent 0.258 lREACT, about 0.31 a
day. [Reactive MCP](https://mcp.rnk.dev)'s `get_rc_health` reads the first guard
(`0x72E3FC00fC682D4ce652523A9582De70A01f6EEc`) as IN_DEBT_BLOCKED and the current one as HEALTHY.

## How the reactive contract is used

`ClearlineHub` ([src/ClearlineHub.sol](src/ClearlineHub.sol)) runs on Lasna and does all of the cross-chain work:

| Reactive feature | Where |
|---|---|
| Subscriptions to every event of each spoke, added at registration (`SYSTEM.subscribe`, topic wildcard) | `registerSpoke` |
| Per-order state machine driven by logs from two chains | `react` → `_onOpened`, `_onDelivered`, `_onQueued`, `_onExpired`, `_onSettled`, `_onRefunded` |
| Callbacks to both chains (`requestCallbackV_1_0`) | `_advance`, `_nudge`, LP payouts |
| Cron subscribed only while orders are live, unsubscribed when idle (ticks are billed even when idle) | `_ensureCron`, `_stopCron`, `_sweep` |
| Cross-chain state no single chain has: inventory, commitments, LP shares | LP ledger, `available()` |
| Pricing from that state: requotes a route when its destination changes inventory tier | `_reprice`, `_requote` |
| Reacting to evidence of an origin reorg: write-off and halt of instant delivery | `_onSettleRejected` |
| Settlement for third-party fills: sees a solver's fill on one chain, releases its escrow on the other | `_onDelivered`, `_advance` |
| Debt handling: public `coverDebt()` on hub and spokes, so anyone can restart a stalled contract | both contracts |
| Catching up after missed events: repeated orders ignored, deposits credited once, payouts reported before their funding carried as a shortfall | `_onOpened`, `_onLiquidityDeposited`, `inventoryShortfall` |
| One reactive contract calling another inside its `react()`: a condition releases a standing order, and the payout callback leaves in that same transaction | `release` (hub), `RescueGuard._start` |
| Telling a condition contract about its order (armed, a part closed, disarmed), each call capped at 250,000 gas | `_notify` |
| Subscriptions that follow the state: the guard listens to every price only near a line, and to a cron otherwise | `RescueGuard._watch`, `_rest` |

Spokes ([src/ClearlineSpoke.sol](src/ClearlineSpoke.sol)) accept callbacks only from their chain's
callback proxy (`onlyServiceProvider`) and only when the injected sender is the hub (`onlyCallbackSender`).

## Repository

```
src/
  ClearlineHub.sol           reactive contract (Lasna)
  ClearlineSpoke.sol         vault + escrow + payout queue (Base Sepolia, Unichain Sepolia)
  erc7683/                   ClearlineResolver, the ERC's interfaces, ERC-7930 addresses
  rescue/                    RescueGuard (a standing-order condition), RescueReceiver, Morpho and Chainlink interfaces
  interfaces/                IClearlineSpoke, IClearlineCondition, IClearlineRecipient
  libraries/OrderLib.sol     the order, the standing order and their ids
test/
  utils/ReactiveSim.sol      simulated Reactive Network: subscriptions, react() under the 900k gas cap,
                             callback proxies with gas limits and sender injection, cron, dropped callbacks
  Clearline.e2e.t.sol        end-to-end flows, failure cases, security, fuzzing
  ClearlineUnit.t.sol        validation, admin and access control
  ClearlineFees.t.sol        inventory pricing: tiers, hysteresis, stale quotes, minimum output
  ClearlineSolver.t.sol      solver fills: held, queued and racing orders, reorgs, repayment
  ClearlineResolver.t.sol    the resolved order, and a fill built from nothing but it
  ClearlineRecovery.t.sol    a hub in debt, lost events, announcing orders and deposits again
  ClearlineStanding.t.sol    standing orders: release, pay and call, parts returned, cancel and refund
  Rescue.t.sol               Rescue end to end against Morpho and Chainlink stand-ins: rescues, a crash
                             under 16 loans, the guard's three speeds
  invariant/                 random multi-chain traffic with safety and liveness invariants
script/
  Deploy.s.sol               DeployHub, DeploySpoke, DeployResolver, ConfigureHub
  deploy.sh                  full testnet deploy, resumable from a failed step
  DeployRescue.s.sol         the guard on Lasna; Morpho's oracle, a market and the receiver on Base
  deploy-rescue.sh           Rescue on top of a deployment
  verify.sh                  Sourcify verification of every deployed contract
web/                         the web app: landing page, Send, Rescue, Proof, Build, Pool (Next.js)
harness/                     TypeScript: local devnet, relayer stand-in, seeding, latency harness,
                             traffic bot, flow recorder (paths), an ERC-7683 solver,
                             JUDGES.md / write-up generator
docs/                        SECURITY.md, LATENCY.md, SUBMISSION.md (generated)
JUDGES.md                    generated: contracts, every flow with tx links, latency, fee requotes
.github/workflows/ci.yml     fmt, build, tests, deep invariants, harness typecheck
```

## Run the tests

Requires [Foundry](https://getfoundry.sh) and solc 0.8.29.

```bash
forge test                                   # 140 tests: e2e, unit, fuzz, invariants, standing orders, Rescue
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=64 forge test --mc ClearlineInvariantTest
```

The invariant suite drives random orders, deposits, withdrawals, solver fills, dropped callbacks, lost
events, a hub that goes into debt, and time jumps across both chains and checks, after every call: each spoke's token balance equals its books; no order is both
paid and refunded; no token is created. After each run it pays the hub's debt, announces again whatever
is still in escrow, lets the network go quiet, and checks that every order resolved and the hub's ledger
matches both spokes exactly.

## Run it locally (no faucets)

Three anvil chains with the real chain IDs and block times (Lasna 1 s, Base Sepolia 200 ms, Unichain
Sepolia 1 s), the contracts deployed by the real deploy scripts, and a relayer that stands in for
Reactive Network:

```bash
cd harness && npm install
npm run localnet                      # terminal 1: chains + deploy + relayer
npm run seed                          # terminal 2: mint test USDC, add liquidity on both chains
npm run latency -- --count 20         # open orders both ways and time every leg
npm run latency -- --direction base-uni --count 2 --burst 5
npm run latency -- --direction uni-base --count 1 --amount 600 --timeout 150   # over budget: delayed path
```

The local relayer is an approximation for development. **The numbers that count come from testnet.**

## Deploy to testnet

1. `cp .env.example .env` and set `PRIVATE_KEY` (a fresh testnet key).
2. Fund the deployer:
   - **lREACT on Lasna:** from the deployer itself, send ETH to the faucet contract on Ethereum Sepolia
     `0x9b9BB25f1A81078C544C829c5EB7822d747Cf434` or on Base Sepolia `0x2afaFD298b23b62760711756088F75B7409f5967`
     (1 ETH → 100 lREACT, max 5 ETH per transaction) ([docs](https://dev.reactive.network/reactive-mainnet)).
     The faucet credits the address that sent the ETH, so do not point a public faucet at it. On our
     runs a deploy took about 0.5 lREACT and each order about 0.1.
   - **ETH** on Base Sepolia and Unichain Sepolia for gas and for each spoke's callback fees.
   - **USDC** from [faucet.circle.com](https://faucet.circle.com) on both chains (20 USDC every 2 hours per chain).
3. `./script/deploy.sh` deploys the hub, both spokes and their ERC-7683 resolvers, registers the spokes on
   the hub and sets the budgets and the fee schedule. Addresses land in `deployments/`. If a step fails
   (public RPCs do), repeat from it with `FROM=<step> ./script/deploy.sh`; `./script/verify.sh` then
   verifies all five contracts on Sourcify.
4. `cd harness && npm run seed -- --network testnet --amount 15`
5. `npm run latency -- --network testnet --count 50 --amount 0.5`, then
   `npm run report -- results/latency-testnet-*.csv`. The harness refuses to open an order when the hub
   is in debt or holds less than one order costs: see "Keep the hub funded" in
   [docs/SECURITY.md](docs/SECURITY.md#liveness).
6. `npm run paths -- --network testnet` runs every flow once (instant, delayed, filled by a solver, missed
   by a hub in debt then announced, expired then refunded, queued then paid, LP deposit and withdrawal)
   and records its transactions on all three chains. It
   briefly changes the instant budget and restores it, so pause the traffic bot while it runs.
7. `./script/deploy-rescue.sh` deploys Rescue on top: the guard on Lasna, funded with lREACT; Morpho's
   Chainlink oracle, a WETH/USDC market and the receiver on Base; then it points the guard at them.
   Deposit lREACT for the hub and the guard on Reactive's system contract (`depositTo`): Reactive charges
   those reserves before a contract's own balance, and Reactive MCP's `get_rc_health` counts only them.
8. `npm run judges` regenerates [JUDGES.md](JUDGES.md) and [docs/SUBMISSION.md](docs/SUBMISSION.md) from
   that evidence. Set `REPO_URL`, `VIDEO_URL` and `DASHBOARD_URL` to fill in the links.

### Keep it live until judging

```bash
cd harness
nohup npm run bot -- --network testnet --every 180 --amount 0.2 --topup > bot.log 2>&1 &
```

The bot opens a small order every 3 minutes, alternating direction (its own orders recycle its USDC),
logs every loop to `results/bot-testnet.csv`, and every 10 orders checks the hub's lREACT and both
spokes' callback funds and debt. With `--topup` it refills them from its own wallet. Run it on a machine
that does not sleep. Its orders are labeled in JUDGES.md as our own test traffic, never as demand.

The Rescue guard pays for its own reactions too. Keep reserves on it as well as on the hub, and check both
with `get_rc_health` on [Reactive MCP](https://mcp.rnk.dev): it reports debt, reserves and whether every
subscription is still active.

## Deployed contracts

| Contract | Chain | Address |
|---|---|---|
| ClearlineHub | Reactive Lasna (5318007) | [`0x92dB46167E544B2ae10e3666F0ec459070430aC7`](https://lasna.reactscan.net/address/0x92dB46167E544B2ae10e3666F0ec459070430aC7) |
| ClearlineSpoke | Base Sepolia (84532) | [`0x61853f5138A90c2CEEccB7840e656B313e47B16f`](https://sepolia.basescan.org/address/0x61853f5138A90c2CEEccB7840e656B313e47B16f) |
| ClearlineSpoke | Unichain Sepolia (1301) | [`0x2576eC2e40D7682A9463F248501e863d3C19455E`](https://sepolia.uniscan.xyz/address/0x2576eC2e40D7682A9463F248501e863d3C19455E) |
| ClearlineResolver | Base Sepolia (84532) | [`0x81F5F12F84e2aa5d0A55D97719E06171581513cF`](https://sepolia.basescan.org/address/0x81F5F12F84e2aa5d0A55D97719E06171581513cF) |
| ClearlineResolver | Unichain Sepolia (1301) | [`0xEB7F0C0bFC7Eb3aafCd97Aa3E79Cf23Bd1669507`](https://sepolia.uniscan.xyz/address/0xEB7F0C0bFC7Eb3aafCd97Aa3E79Cf23Bd1669507) |
| RescueGuard | Reactive Lasna (5318007) | [`0xC6E074F7bb6da83D5EB2368a284bb1Fa225aE321`](https://lasna.reactscan.net/address/0xC6E074F7bb6da83D5EB2368a284bb1Fa225aE321) |
| RescueReceiver | Base Sepolia (84532) | [`0x25bd74E600C77915024281d67A013E39814F092F`](https://sepolia.basescan.org/address/0x25bd74E600C77915024281d67A013E39814F092F) |
| Morpho Blue WETH/USDC market, 86% LLTV | Base Sepolia (84532) | market `0xce9fe69b98d05d294abda668efac5346edbdfe32b9dcabb255aadb83aff04abd`, oracle [`0x5F4700c5870F9739deb43358e8dBb65E02b44D6d`](https://sepolia.basescan.org/address/0x5F4700c5870F9739deb43358e8dBb65E02b44D6d) |

Source is verified on Sourcify for every contract we deployed (exact match; `./script/verify.sh`); Morpho Blue
and its oracle factory are Morpho's own deployments. This is the fourth deployment: v4 adds standing orders,
pay-and-call payouts and Rescue. The three before it are tagged
[`deployed-v3`](https://github.com/jerrymusaga/clearline/tree/deployed-v3),
[`deployed-v2`](https://github.com/jerrymusaga/clearline/tree/deployed-v2) (no `announce`; its vaults are paused) and
[`deployed-2026-11-15`](https://github.com/jerrymusaga/clearline/tree/deployed-2026-11-15) (no solver fills, inventory
pricing or reorg halt). Their measurements are kept under `harness/results/`.

## Latency

On testnet the destination was paid 1 to 3 seconds after the origin block in all 54 timed orders on this
deployment (21 at 1 s, 24 at 2 s, 9 at 3 s; median 2 s), by block timestamps. The orders timed on the
earlier deployments fell in the same range. The first rescue repaid its loan 2 seconds after the borrow that
broke its line. In the recorded solver fill, the repayment landed on the origin 2 seconds after the fill; on
the previous deployment, an order the hub had missed was paid 3 seconds after it was announced again.
Measured numbers, generated from on-chain evidence, are in [JUDGES.md](JUDGES.md#5-latency).
Methodology: [docs/LATENCY.md](docs/LATENCY.md). Every measured order records its three transaction
hashes (origin open, Lasna react, destination payout) so any number can be checked on an explorer.

## Security

Testnet software, unaudited. Trust assumptions, owner powers, the reorg budget and known limitations are
in [docs/SECURITY.md](docs/SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). `src/erc7683/IERC7683.sol` is transcribed from the ERC and is CC0.
