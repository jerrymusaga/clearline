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

The app's domain beyond clearline-transfer.vercel.app.

## Direction contract

THESIS: Money crossing between two chains, drawn as a race seen from above: the outside lanes are Base Sepolia and Unichain Sepolia, the infield between them is Reactive Network, and the payment's path crosses at true time scale to land at two seconds. It refuses the bridge template, a centred From/To card over stat tiles.

OWN-WORLD: Photo Finish as DESIGN.md records it: track blue ground, white 4 px lane paint, a track-shade infield band for Reactive, stencilled plates, a shared time ruler, timing yellow only for measured time, the finish line and the main action; white results sheets in ink; nothing rounded, shadowed or blurred.

STORY: The visitor understands USDC moves between chains in about two seconds with one contract in between. They believe it because the hero replays real testnet transfers, every mark opening its transaction. They Send; the sheet below shows they can also protect a loan or earn as an LP.

FIRST VIEWPORT: Header with wordmark, Send, Rescue, Pool, Proof, Build and the route lamp over a 4 px rule. Headline top left at display size with one plain line of lede saying what Clearline does; clock top right in yellow with one caption line and the transfer's three links. A 0 to 10 s ruler over three full-width lanes, Base Sepolia, the Reactive infield, Unichain Sepolia; real transfers replayed at true speed, the path from the send through the infield to the payout, a yellow finish line at the measured time. The visitor's own lane holds the send row: amount, direction, receive line and a yellow Send. Below, one white sheet: Send, Protect a loan and Earn, one line each, then the proof in one sentence.

FORM: Two chains, two lanes; my rank 7 of 7, dealt to lead and locked by the user; seed:d0b1c645473954cb. Distilled on 2026-11-21 at the user's request ("so many writings, txn details before a user performs something"): the hero carries transfers only (no heat switch, no rescue replay, no what-if), and the results table, how-it-works, slow outcomes and solver comparison moved to Proof. Motion: clock-true and linear, the path drawn at one second per second, the finish line flashing once.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
