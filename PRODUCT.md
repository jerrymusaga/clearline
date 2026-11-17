# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Next.js, deployed on Vercel: a landing page plus app flows (bridge, activity, pool), not a single-page app. The owner's decision. The contracts and a TypeScript harness (viem) already exist in this repository; the web app does not yet.

## Users

- **Primary: a first-time visitor who already has a wallet**, usually a hackathon judge from the Reactive team or a developer. They arrive from the DoraHacks submission or the README, mostly without test USDC or gas on either chain, and decide within a minute whether this works and whether it matters. Many will first meet the product through a demo video under three minutes, recorded from this app.
- Someone moving USDC between Base Sepolia and Unichain Sepolia, who signs one transaction on the origin chain.
- A liquidity provider who deposits USDC on either chain and earns the route fee.
- A solver, who needs contract addresses and the ERC-7683 resolver, not a screen.

## Product Purpose

Clearline moves USDC between Base Sepolia and Unichain Sepolia. A user escrows on one chain; a reactive contract on Reactive Network (the hub) sees the event and has a vault on the other chain pay the recipient from pooled liquidity.

Success for the app: a first-time visitor understands that in one screen, watches a real transfer complete, and can send their own with one signature. Success for the project: first place in the "Every Second Counts" track of the Reactive Omni Buildathon (deadline 2026-12-05).

## Positioning

The first thing a visitor should understand is speed: USDC arrives on the other chain about two seconds after it is sent (measured: 1 to 3 s after the origin block in 30 of 30 timed transfers, median 2 s). The reason it can be claimed is that nothing off-chain sits between the chains: no solver, relayer, attester or keeper. The hub contract is the only component in the middle.

## Operating Context

- Testnets only: Base Sepolia (84532), Unichain Sepolia (1301), Reactive Lasna (5318007). Users never transact on Lasna.
- Each transfer is three linked transactions on three chains (origin event, the hub's reaction, destination payout), each with its own block explorer.
- Visitors without funds watch first: recorded transfers replayed with their real transaction links, and live transfers as they happen. A wallet is needed only to send.
- Test USDC comes from faucet.circle.com; gas from each chain's faucet.
- The hub pays about 0.1 lREACT per transfer from an operator-funded balance. If it runs out it stops reacting, so the app has to show when the route cannot currently serve a transfer.
- Judging criteria, each scored 1 to 5: Execution, Integration, Usefulness, Craft ("readable code, a working demo, and documentation someone else could follow").

## Capabilities and Constraints

- One signature to send: `openWithPermit` (EIP-2612), with a minimum-received guard.
- Before signing, the contracts can tell the user: the fee for this direction right now (1 to 40 bps, 5 when the pool is balanced), what they will receive, whether the transfer is within the instant budget or will be held about 60 s, and whether the destination is short of liquidity (the payout then queues).
- Outcomes a transfer can have: paid in seconds; held for finality, then paid; queued, then paid; expired and refunded in full on the origin; filled by a solver; missed by the hub and announced again, which anyone can do.
- Liquidity providers: deposit on either chain, shares held by the hub, withdrawal paid in seconds when liquidity is free.
- Readable on-chain without a wallet: pool inventory per chain, route fees, instant budget, the hub's funding state, every transfer's events.
- Terms used in the contracts and docs: hub, vault (spoke), route, instant budget, origin, destination.
- Undecided: the app's domain; whether a page for solvers ships in the first version.

## Brand Commitments

The name Clearline is fixed. Logo, colour and type are open. Writing in everything public is plain and specific: no hype words, no decorative emoji, no claim without a transaction or a test behind it. The owner's standing instruction is that nothing may look or read machine-made.

## Evidence on Hand

- Deployed, source-verified contracts: addresses in `deployments/` and the README.
- Seven recorded flows with every transaction: `harness/results/paths-testnet.json`, rendered in `JUDGES.md`.
- 30 timed transfers with three transaction hashes each: `harness/results/latency-testnet-*.csv`, summarized in `harness/results/summary.md`.
- 74 recorded fee changes: `harness/results/requotes-testnet.json`.
- Published comparison figures with sources: `docs/LATENCY.md` (CCTP Fast Transfer, 8 to 20 s).
- There are no users, testimonials, audits, press or mainnet deployment, and none may be implied. The only traffic so far is our own test traffic.

## Product Principles

1. Show the transfer instead of describing it. Every claim on screen is a real transaction someone can open.
2. Say what will happen before the signature, including when it will be slow.
3. One number leads: seconds from send to funds.
4. Nothing asks for a wallet until the visitor wants to send.
5. Plain words. A term appears only if the contracts use it.
