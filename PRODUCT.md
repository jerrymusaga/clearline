# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Next.js 16 on Vercel (`web/`), viem with no wagmi, no server: the chains' public RPCs allow browser requests. A landing page plus working screens (Send, Rescue, Proof, Build, Pool). The contracts (Foundry) and a TypeScript harness (viem) live in the same repository.

## Users

- **Primary: a first-time visitor who already has a wallet**, usually a hackathon judge from the Reactive team or a developer. They arrive from the DoraHacks submission, the README or X, mostly without test USDC or gas on either chain, and decide within a minute whether this works and whether it matters. Many first meet the product through a demo video under three minutes, recorded from this app.
- Someone moving USDC between Base Sepolia and Unichain Sepolia, who signs one transaction on the origin chain.
- A borrower with a Morpho Blue loan on Base Sepolia who keeps USDC on Unichain Sepolia and wants the loan repaid from it before it can be liquidated.
- A liquidity provider who deposits USDC on either chain and earns the route fee.
- A developer who wants to release money held on one chain to another when a condition of their own holds (a standing order), and a solver, who needs contract addresses and the ERC-7683 resolver, not a screen.

## Product Purpose

Clearline moves USDC between Base Sepolia and Unichain Sepolia. A user escrows on one chain; a reactive contract on Reactive Network (the hub) sees the event and has a vault on the other chain pay the recipient from pooled liquidity.

A standing order holds USDC on one chain until a condition contract on Reactive Network, named by its owner, releases it to another chain. The release and the payout happen in one Reactive loop, and the payout can call the recipient with data. Rescue is the first condition built on it: it watches a Morpho Blue loan and Chainlink's ETH/USD on Base Sepolia, and when the loan falls under the borrower's line, it releases the borrower's USDC on Unichain to repay the loan on Base.

Success for the app: a first-time visitor understands both in one screen, watches a real transfer and a real rescue, and can send or protect with their own wallet. Success for the project: first place in the "Every Second Counts" track of the Reactive Omni Buildathon (deadline 2026-12-05).

## Positioning

The first thing a visitor should understand is speed: USDC arrives on the other chain about two seconds after it is sent. The second is what that speed buys: a loan on one chain repaid with money on another, about two seconds after the event that put it in danger. Both can be claimed because nothing off-chain sits between the chains: no solver, relayer, attester or keeper.

## Operating Context

- Testnets only: Base Sepolia (84532), Unichain Sepolia (1301), Reactive Lasna (5318007). Users never transact on Lasna.
- A transfer is three linked transactions on three chains (origin event, the hub's reaction, destination payout); a rescue adds the event that triggered it (a Chainlink update or a Morpho event), and the guard's reaction and the hub's release share one Lasna transaction.
- Visitors without funds watch first: recorded transfers and rescues replayed with their real transaction links, and live state read from the chains. A wallet is needed only to send or protect.
- Test USDC comes from faucet.circle.com; gas from each chain's faucet. A visitor with no Morpho loan can open a small test loan on our WETH/USDC market.
- The hub and the guard pay for their reactions in lREACT from operator-funded balances. If either runs out it stops reacting, so the app has to show when a route or Rescue cannot currently act.
- Judging criteria, each scored 1 to 5: Execution, Integration, Usefulness, Craft ("readable code, a working demo, and documentation someone else could follow").

## Capabilities and Constraints

- Sending is one transaction (`openAtLeast`, with a minimum-received guard), plus an approval the first time. The vault also offers `openWithPermit` (EIP-2612), but the site does not ask for permit signatures: MetaMask's security checks flagged that pattern on our domain as malicious.
- Before signing, the contracts can tell the user: the fee for this direction now (1 to 40 bps, 5 when the pool is balanced), what they will receive, whether the transfer is within the instant budget or will be held about 60 s, and whether the destination is short of liquidity (the payout then queues).
- Outcomes a transfer can have: paid in seconds; held for finality, then paid; queued, then paid; expired and refunded in full on the origin; filled by a solver; missed by the hub and announced again, which anyone can do.
- Standing orders: open with an amount, a condition contract and two data fields; released in parts only after the escrow is final; a part the destination cannot pay returns to the order; the owner can cancel and is refunded what was never released.
- Rescue: a plan is a reserve on Unichain, a health at which to act and a health to restore. The guard computes health the way Morpho does, from Morpho's and Chainlink's events, and releases what brings the loan back to its target, gross of Clearline's fee. Without it, liquidation at an 86% LLTV costs the borrower about 4.38% of the debt (Morpho's incentive formula).
- Liquidity providers: deposit on either chain, shares held by the hub, withdrawal paid in seconds when liquidity is free.
- Readable on-chain without a wallet: pool inventory per chain, route fees, instant budget, the hub's and the guard's funding, every transfer's and rescue's events, a protected loan's health.
- Terms used in the contracts and docs: hub, vault (spoke), route, instant budget, origin, destination, standing order, condition, release, reserve.

## Brand Commitments

The name Clearline is fixed. The visual identity is Photo Finish (DESIGN.md). Writing in everything public is plain and specific: no hype words, no decorative emoji, no claim without a transaction or a test behind it. The owner's standing instruction is that nothing may look or read machine-made.

## Evidence on Hand

- Deployed, source-verified (Sourcify) v4 contracts: addresses in `deployments/` (hub, vaults, resolvers, `rescue-lasna.json`, `rescue-84532.json`).
- The first rescue on testnet, with every transaction: `harness/results/rescue-testnet.json` (a loan on Base repaid 1.617392 USDC from Unichain 2 s after the borrow that broke its line).
- v4's 54 timed transfers (1 to 3 s after the origin block, median 2 s) and six recorded flows (paid at once, held for finality, filled by a solver, queued then paid, expired and refunded, liquidity in and out) in `harness/results/`. v3's 32 timed transfers and seven flows, including a missed order announced again, are archived in `harness/results/deployed-v3/`.
- Published comparison figures with sources: Circle publishes about 8 s to attest a CCTP Fast Transfer from Base or Unichain; an Across solver is repaid 30 to 61 minutes after a fill, read from Across's HubPool on mainnet (`harness/src/across.ts`).
- There are no users, testimonials, audits, press or mainnet deployment, and none may be implied. The only traffic so far is our own test traffic.

## Product Principles

1. Show the transfer, and the rescue, instead of describing them. Every claim on screen is a real transaction someone can open.
2. Say what will happen before the signature, including when it will be slow.
3. One number leads: seconds, from the event to the funds.
4. Nothing asks for a wallet until the visitor wants to send or protect.
5. Plain words. A term appears only if the contracts use it.
