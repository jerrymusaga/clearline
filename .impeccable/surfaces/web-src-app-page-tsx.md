---
version: 1
slug: "web-src-app-page-tsx"
primary_target: "web/src/app/page.tsx"
related_targets: ["web/src/app/send/page.tsx","web/src/app/results/page.tsx","web/src/app/pool/page.tsx"]
---

# Clearline web: landing page and app screens

## Scope and mode

The landing page (`/`) is Persuade. Send, Results and Pool are Operate and inherit this world through type, palette, density and one signature move, the timed lane.

## Audience, job, action

A first-time visitor with a wallet, usually a hackathon judge or a developer, mostly without test funds. Within a minute they should understand that USDC reaches the other chain in about two seconds with one contract in between, believe it because they watched a real transfer, and be able to send their own from the same screen.

## Proof and content

Recorded testnet transfers with their three transactions each (30 timed, 7 flows), read from `web/src/data/recorded.json`, and live route state read from the chains. Circle's published 8 to 20 s is shown as their published figure with its source, never as our measurement. No users, testimonials or audits exist and none are implied.

## Constraints

Watching needs no wallet. Plain words; a term appears only if the contracts use it. Yellow is never used for small text on blue. Works with motion turned off and on a phone; desktop first, because the demo video is recorded there.

## Unresolved

The app's domain. Whether a page for solvers ships in the first version.

## Direction contract

THESIS: A transfer is a race against the clock that the visitor watches. Time is drawn to scale across the page, and Clearline's lane finishes in about two seconds while the lane for the published 8 to 20 s keeps running. It refuses the dark page with a centred From/To card over a row of stat tiles.

OWN-WORLD: Track blue (#1769C2) covers every landing section. White lane paint, 4 px lines, rules it into full-width lanes with stencilled number plates. Timing yellow (#FFD21F) appears only as measured time (clock, finish line, time marks) and as the Send action. Results sit on white sheets in ink (#0B1220) with heavy table rules. Bars are flat and square-ended, ranges are hatched, nothing is rounded, shadowed or blurred. Big Shoulders, with its stencil cut for plates, is the track's voice for plates, lane labels and times; Parkinsans is the reading voice.

STORY: The visitor understands that USDC goes from one chain to the other in about two seconds with one contract in between. They believe it because lane 1 replays a real recorded transfer at real speed and every mark opens its transaction. They enter an amount in lane 3 and send, and watch their own lane run.

FIRST VIEWPORT: Wordmark, three links and the route status on the blue at the top. Headline top left at display size; the running clock top right in yellow with the transfer's id under it. Below, a time ruler from 0 to 20 s over three full-width lanes: lane 1 the replay with its bar and time; lane 2 the published range, solid to 8 s and hatched to 20 s; lane 3 the working send row with amount, direction, the receive line and a yellow Send. A yellow finish line crosses lanes 1 and 2 at the measured time. The white results sheet begins at the foot of the viewport.

FORM: Photo Finish (race timing: lanes, time ruler, results sheet), first on the grounded list and the user's choice from the pick card; seed:0d2e3b74c9ddd282. Signature interaction: the judge's hairline, a vertical cursor that follows the pointer across the lanes and reads the time under it, with every mark opening its transaction. Motion grammar: clock-true and linear; bars grow one second per second, the clock ticks in tenths, nothing eases or bounces, and the finish line flashes once when a transfer lands.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
