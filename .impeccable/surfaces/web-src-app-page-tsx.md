---
version: 1
slug: "web-src-app-page-tsx"
primary_target: "web/src/app/page.tsx"
related_targets: ["web/src/app/send/page.tsx","web/src/app/results/page.tsx","web/src/app/pool/page.tsx","web/src/app/build/page.tsx"]
---

# Clearline web: landing page and app screens

## Scope and mode

The landing page (`/`) is Persuade. Send, Rescue, Proof (`/results`) and Pool are Operate; Build is Read. They inherit this world through type, palette, density and one signature move, the timed lane. Rescue has its own surface brief.

## Audience, job, action

A first-time visitor with a wallet, usually a hackathon judge or a developer, mostly without test funds. Within a minute they should understand that USDC reaches the other chain in about two seconds with one contract in between, and that the same two seconds can repay a loan on one chain with money on the other; believe it because they watched real testnet events; and act: Send, or Protect a loan.

## Proof and content

Recorded v4 testnet transfers and rescues with every transaction, read from `web/src/data/recorded.json`, and live state read from the chains. Circle's ~8 s to attest is their published figure with its source, never our measurement. The price handle is a what-if and says so. No users, testimonials or audits exist and none are implied.

## Constraints

Watching needs no wallet. Plain words; a term appears only if the contracts use it. Yellow only for measured time, the finish line and the main action. No dates or clock times on screen. Works with motion off and on a phone; desktop first, because the demo video is recorded there.

## Unresolved

The app moved to useclearline.vercel.app (the old address was flagged by MetaMask); a custom domain is still open.

## Direction contract

THESIS: Money crossing between two chains, drawn as a race seen from above: the outside lanes are Base Sepolia and Unichain Sepolia, the infield between them is Reactive Network, and the payment's path crosses at true time scale to land at two seconds. It refuses the bridge template, a centred From/To card over stat tiles.

OWN-WORLD: Photo Finish as DESIGN.md records it: track blue ground, white 4 px lane paint, a track-shade infield band for Reactive, stencilled plates, a shared time ruler, timing yellow only for measured time, the finish line and the main action; white results sheets in ink; nothing rounded, shadowed or blurred.

STORY: The visitor understands that when something happens on one chain, it is paid on the other about a second later, and that Reactive Network is what decides. They believe it because the hero replays four real runs, a transfer, a rescue, a Chainlink price and a market result, each crossing the Reactive lane where its decision is shown, every mark opening its transaction. They Send or try Pay when; the sheet below names each use by the event that sets it off.

FIRST VIEWPORT: Header with wordmark, Send, Pay when, Rescue, Pool, Proof, Build and the route lamp over a 4 px rule. Headline top left ("If it happens there, it's paid here.") with one plain line; Send and Pay when under it. Clock top right in yellow with one sentence ("When ... : paid on ... N s later") and the run's three links. A ruled row of four events with their measured times, then a 0 to 4 s ruler over three lanes, Base Sepolia, the wider Reactive Network infield, Unichain Sepolia: each run's path goes from the event through the decision plate in the infield to the payment, and a dashed line brings the USDC from the other chain when the event and the payment share one. Below, one white sheet: Send, Pay when, Rescue, Earn, Build, one line each, then the proof in one sentence.

FORM: Two chains, two lanes; my rank 7 of 7, dealt to lead and locked by the user; seed:d0b1c645473954cb. Distilled on 2026-11-21 at the user's request ("so many writings, txn details before a user performs something"): the hero carries transfers only (no heat switch, no rescue replay, no what-if), and the results table, how-it-works, slow outcomes and solver comparison moved to Proof. Motion: clock-true and linear, the path drawn at one second per second, the finish line flashing once.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
