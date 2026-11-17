# Clearline

[![ci](https://github.com/jerrymusaga/clearline/actions/workflows/ci.yml/badge.svg)](https://github.com/jerrymusaga/clearline/actions/workflows/ci.yml)

**USDC from Base Sepolia to Unichain Sepolia (and back), paid on the destination about two seconds after the origin block, with nothing off-chain in between.**

**Live app: [clearline-transfer.vercel.app](https://clearline-transfer.vercel.app).** Send test USDC from your own wallet
and watch the clock, or open [Results](https://clearline-transfer.vercel.app/results#verify) and have your browser check
every timed transfer against the three chains.

[![Clearline's home page: a real testnet transfer paid 2 s after its origin block, beside the ~8 s Circle publishes just to attest a CCTP Fast Transfer](web/src/app/opengraph-image.png)](https://clearline-transfer.vercel.app)

No solver, relayer, attester or keeper is needed: a reactive contract on Reactive Network is the only
component between the two chains.

**Judges:** [JUDGES.md](JUDGES.md) verifies everything in two minutes. The DoraHacks write-up is [docs/SUBMISSION.md](docs/SUBMISSION.md).
The web app's source (send, results, pool) is in [web/](web/).

Built for the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon/detail), track **Every Second Counts**.
Of the four kinds of entry the [track's announcement](https://blog.reactive.network/reactive-omni-buildathon-thirty-days-to-find-out-what-one-second-buys/)
names, Clearline is two: "withdrawal queues that settle the moment they can" (the payout queue and LP
withdrawals) and "vaults that rebalance as conditions shift" (the hub reprices each route as the pool's
inventory moves, so that flow rebalances it).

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

Spokes ([src/ClearlineSpoke.sol](src/ClearlineSpoke.sol)) accept callbacks only from their chain's
callback proxy (`onlyServiceProvider`) and only when the injected sender is the hub (`onlyCallbackSender`).

## Repository

```
src/
  ClearlineHub.sol           reactive contract (Lasna)
  ClearlineSpoke.sol         vault + escrow + payout queue (Base Sepolia, Unichain Sepolia)
  erc7683/                   ClearlineResolver, the ERC's interfaces, ERC-7930 addresses
  interfaces/IClearlineSpoke.sol
  libraries/OrderLib.sol     the order and its id
test/
  utils/ReactiveSim.sol      simulated Reactive Network: subscriptions, react() under the 900k gas cap,
                             callback proxies with gas limits and sender injection, cron, dropped callbacks
  Clearline.e2e.t.sol        end-to-end flows, failure cases, security, fuzzing
  ClearlineUnit.t.sol        validation, admin and access control
  ClearlineFees.t.sol        inventory pricing: tiers, hysteresis, stale quotes, minimum output
  ClearlineSolver.t.sol      solver fills: held, queued and racing orders, reorgs, repayment
  ClearlineResolver.t.sol    the resolved order, and a fill built from nothing but it
  ClearlineRecovery.t.sol    a hub in debt, lost events, announcing orders and deposits again
  invariant/                 random multi-chain traffic with safety and liveness invariants
script/
  Deploy.s.sol               DeployHub, DeploySpoke, DeployResolver, ConfigureHub
  deploy.sh                  full testnet deploy, resumable from a failed step
  verify.sh                  Sourcify verification of the five deployed contracts
web/                         the web app: landing page, Send, Results, Pool (Next.js)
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
forge test                                   # 96 tests: e2e, unit, fuzz, invariants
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
7. `npm run judges` regenerates [JUDGES.md](JUDGES.md) and [docs/SUBMISSION.md](docs/SUBMISSION.md) from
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

## Deployed contracts

| Contract | Chain | Address |
|---|---|---|
| ClearlineHub | Reactive Lasna (5318007) | [`0xAe8ba220d16442d7ea28741a4bA9f6cf3dd3a711`](https://lasna.reactscan.net/address/0xAe8ba220d16442d7ea28741a4bA9f6cf3dd3a711) |
| ClearlineSpoke | Base Sepolia (84532) | [`0x26796E1E9caD26835e12B60bAeB1c1e23515f63c`](https://sepolia.basescan.org/address/0x26796E1E9caD26835e12B60bAeB1c1e23515f63c) |
| ClearlineSpoke | Unichain Sepolia (1301) | [`0x3aB43eC7a09B6821CCa813B4Bc01873Edbc4Be61`](https://sepolia.uniscan.xyz/address/0x3aB43eC7a09B6821CCa813B4Bc01873Edbc4Be61) |
| ClearlineResolver | Base Sepolia (84532) | [`0x94e4Dc0CE00058f86cbeE4c0A7Ce8291a757B82a`](https://sepolia.basescan.org/address/0x94e4Dc0CE00058f86cbeE4c0A7Ce8291a757B82a) |
| ClearlineResolver | Unichain Sepolia (1301) | [`0xd83123986B5024D02277CcD5a6BB122eA3E64706`](https://sepolia.uniscan.xyz/address/0xd83123986B5024D02277CcD5a6BB122eA3E64706) |

Source is verified on Sourcify for all five (exact match; `./script/verify.sh`). This is the third deployment,
tagged [`deployed-v3`](https://github.com/jerrymusaga/clearline/tree/deployed-v3). The two before it are tagged
[`deployed-2026-11-15`](https://github.com/jerrymusaga/clearline/tree/deployed-2026-11-15) (no solver fills, inventory
pricing or reorg halt) and [`deployed-v2`](https://github.com/jerrymusaga/clearline/tree/deployed-v2) (no `announce`; its
vaults are paused). Their measurements are kept under `harness/results/`.

## Latency

On testnet the destination was paid 1 to 3 seconds after the origin block in all 30 timed orders on this
deployment (median 2 s), by block timestamps. The 17 orders timed on the two earlier deployments fell in
the same range. In the recorded solver fill, the repayment landed on the origin 2 seconds after the fill,
and an order the hub had missed was paid 3 seconds after it was announced again. Measured numbers, generated from on-chain evidence, are in [JUDGES.md](JUDGES.md#4-latency).
Methodology: [docs/LATENCY.md](docs/LATENCY.md). Every measured order records its three transaction
hashes (origin open, Lasna react, destination payout) so any number can be checked on an explorer.

## Security

Testnet software, unaudited. Trust assumptions, owner powers, the reorg budget and known limitations are
in [docs/SECURITY.md](docs/SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). `src/erc7683/IERC7683.sol` is transcribed from the ERC and is CC0.
