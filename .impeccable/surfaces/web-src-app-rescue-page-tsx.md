---
version: 1
slug: "web-src-app-rescue-page-tsx"
primary_target: "web/src/app/rescue/page.tsx"
related_targets: []
---

# Clearline web: Rescue

## Scope and mode

The Rescue page (`/rescue`) is Operate: watch a protected loan, then protect your own. It inherits Photo Finish from the landing page's world.

## Audience, job, action

A first-time visitor with a wallet, usually a judge, mostly without a Morpho loan. They watch our live protected loan, understand what a plan does in one sentence, open a small test loan if they have none, set a reserve and two lines, and protect it with one transaction on Unichain Sepolia. A returning visitor sees their loan's health, reserve and every rescue.

## Proof and content

Our demo loan and its standing order read live from the chains (Morpho on Base Sepolia, the guard and hub on Lasna, the vault on Unichain); every rescue with its transactions and measured seconds from `web/src/data/recorded.json` and live events; the preview computed from the live price and the visitor's own loan.

## Constraints

Nothing asks for a wallet until the visitor acts. States: no wallet, wrong network, no loan (test loan offered), no USDC or gas on Unichain (faucet help), plan not final yet (releases wait about 60 s), guard or hub out of funds, rescue in flight, rescued, reserve spent, cancelled. Yellow only for measured seconds and Protect. No dates or clock times.

## Unresolved

Whether visitors may edit or top up an existing plan in this round, or only cancel and reopen.

## Direction contract

THESIS: Protection is a plan the visitor assembles: three units, reserve on Unichain, act-below line and restore line, joined into a strip that reads back as one sentence, beside a live preview of what a rescue would pay at today's price. It refuses the lending dashboard, gauges stacked over a long form.

OWN-WORLD: Photo Finish: a track-blue band carries the headline, our live loan's status and the step track; white sheets carry the plan in 3 px ink units, the preview in a ruled ink box and the history in a results table; yellow only for measured seconds and the Protect action.

STORY: The visitor watches our loan stay protected (live health, reserve left, the last rescue in seconds with its transactions), reads what a plan does in one sentence, opens a test loan if they need one, sets the three units and protects it with one transaction.

FIRST VIEWPORT: Header with Rescue current. Blue band: headline left with one line of lede; right, a box OUR LOAN, LIVE with health at display size, a lit tag for a new rescue that holds until seen, reserve left and the last rescue's seconds. Under it the step track, 1 Connect, 2 Your loan, 3 Your plan, 4 Protected, ticking off. White sheet: YOUR PLAN with the three units in a row joined by arrows and the plan sentence beneath; right, the preview box AT THE CURRENT PRICE with health now, the ETH price at which a rescue starts, what it would repay, the measured seconds and a full-width yellow Protect over "One transaction on Unichain Sepolia".

FORM: Plan builder; my rank 4 of 7, dealt to lead and locked by the user; seed:d8a34e591eb25593. Signature interaction: units edit in place, by step buttons or typed values, and the sentence and preview recompute live; a rescue that lands while the page is open lights its history row and the status tag until acknowledged. Motion: values change without easing; a new rescue row lights once.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
