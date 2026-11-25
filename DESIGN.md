---
name: Clearline
description: USDC across chains in about two seconds, and loans rescued from another chain, drawn as a race on a running track.
colors:
  track: "#1769c2"
  track-deep: "#0f4e96"
  track-pale: "#e9f1fb"
  published: "#8fb7e3"
  paint: "#ffffff"
  time: "#ffd21f"
  ink: "#0b1220"
  ink-soft: "#33466a"
  sheet: "#ffffff"
  rule: "#c6d6ea"
  warn: "#8a4b00"
  stop: "#a3211f"
typography:
  display:
    fontFamily: "Parkinsans, Avenir Next, Segoe UI, sans-serif"
    fontSize: "clamp(2.5rem, 1.2rem + 4.6vw, 5rem)"
    fontWeight: 700
    lineHeight: 1.04
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Parkinsans, Avenir Next, Segoe UI, sans-serif"
    fontSize: "clamp(1.875rem, 1.3rem + 2vw, 2.75rem)"
    fontWeight: 700
    lineHeight: 1.04
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Parkinsans, Avenir Next, Segoe UI, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 500
    lineHeight: 1.4
  body:
    fontFamily: "Parkinsans, Avenir Next, Segoe UI, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum"
  label:
    fontFamily: "Parkinsans, Avenir Next, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 700
    lineHeight: 1.25
  clock:
    fontFamily: "Big Shoulders, DIN Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(4.25rem, 8.6vw, 7.25rem)"
    fontWeight: 800
    lineHeight: 0.82
  time-mark:
    fontFamily: "Big Shoulders, DIN Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(3.25rem, 6.2vw, 5.25rem)"
    fontWeight: 800
    lineHeight: 0.9
  track-voice:
    fontFamily: "Big Shoulders, DIN Condensed, Arial Narrow, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "0.04em"
  plan-value:
    fontFamily: "Big Shoulders, DIN Condensed, Arial Narrow, sans-serif"
    fontSize: "2.75rem"
    fontWeight: 800
    lineHeight: 1
  plate:
    fontFamily: "Big Shoulders Stencil, Big Shoulders, DIN Condensed, sans-serif"
    fontSize: "2.625rem"
    fontWeight: 800
    lineHeight: 1
  code:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "0.92em"
    letterSpacing: "-0.01em"
rounded:
  none: "0px"
spacing:
  line: "4px"
  edge: "clamp(1.25rem, 3.2vw, 2.75rem)"
  wide: "90rem"
  plate: "3.375rem"
  small-plate: "2.375rem"
  control: "3.5rem"
  lane: "clamp(6.75rem, 13.8vh, 8.25rem)"
  lane-home: "clamp(5rem, 8.8vh, 8.25rem)"
components:
  button-send:
    backgroundColor: "{colors.time}"
    textColor: "{colors.ink}"
    typography: "{typography.track-voice}"
    rounded: "{rounded.none}"
    padding: "0.3rem 1.75rem 0"
    height: "3.5rem"
  button-send-hover:
    backgroundColor: "{colors.paint}"
    textColor: "{colors.ink}"
  button-send-sheet:
    backgroundColor: "{colors.time}"
    textColor: "{colors.ink}"
    typography: "{typography.track-voice}"
    rounded: "{rounded.none}"
    height: "3.75rem"
    width: "100%"
  button-send-sheet-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.time}"
  button-primary-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paint}"
    typography: "{typography.track-voice}"
    rounded: "{rounded.none}"
    height: "3.75rem"
    width: "100%"
  button-primary-ink-hover:
    backgroundColor: "{colors.track}"
    textColor: "{colors.paint}"
  button-secondary:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0.625rem 1.125rem"
  button-secondary-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paint}"
  button-track-outline:
    backgroundColor: "transparent"
    textColor: "{colors.paint}"
    rounded: "{rounded.none}"
    padding: "0.5rem 1rem"
  button-track-outline-hover:
    backgroundColor: "{colors.paint}"
    textColor: "{colors.track}"
  button-step:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    width: "2.625rem"
    height: "2.25rem"
  button-step-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paint}"
  input-sheet:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 1rem"
    height: "3.5rem"
  input-track:
    backgroundColor: "transparent"
    textColor: "{colors.paint}"
    rounded: "{rounded.none}"
    padding: "0 1rem"
    height: "3.5rem"
  plan-unit:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    typography: "{typography.plan-value}"
    rounded: "{rounded.none}"
    padding: "0.75rem 0.875rem 0.875rem"
  lane-plate:
    backgroundColor: "{colors.paint}"
    textColor: "{colors.track}"
    typography: "{typography.plate}"
    rounded: "{rounded.none}"
    size: "3.375rem"
  ink-plate:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paint}"
    rounded: "{rounded.none}"
    size: "2.5rem"
  time-plate:
    backgroundColor: "{colors.time}"
    textColor: "{colors.ink}"
    typography: "{typography.track-voice}"
    rounded: "{rounded.none}"
    padding: "0.2rem 0.45rem 0.05rem"
  code-block:
    backgroundColor: "{colors.track-pale}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.none}"
    padding: "1rem 1.125rem"
  results-sheet:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
---

# Design System: Clearline

## Overview

**Creative North Star: "Photo Finish"**

Clearline is a running track seen from above. Track blue covers the page. White lane paint, four pixels wide, divides it into full-width lanes. Each lane opens with a stencilled number plate. Time is drawn to scale: a ruler runs across the top of the lanes, one second is the same length in every lane, and bars grow one second per second. Results go on white sheets in ink, the way a meet posts its results board.

The system is flat and square. Nothing is rounded, shadowed or blurred. Bars are solid lane paint with square ends. A range that someone else published, rather than one we measured, is hatched paint, never an outlined box. Timing yellow is rare on purpose. It marks measured time and the two main actions, Send and Protect. So wherever yellow appears, the eye knows it is looking at a real result or the one thing to do.

Every figure is real. Times, amounts and transaction marks come from recorded transfers and rescues or from live chain reads, and each mark opens its transaction. The UI shows durations, never calendar dates or clock times.

**Key Characteristics:**
- Track blue ground, white 4 px lane paint, white results sheets in ink.
- A shared time ruler: every lane measures the same course in seconds.
- Timing yellow for measured time, Send and Protect only.
- Big Shoulders (and its stencil cut) is the track's voice; Parkinsans is the reading voice.
- Zero radius, zero shadow, zero blur; ranges are hatched.
- Motion follows the clock and is linear, with one stepped flash when a transfer or rescue lands.

## Colors

One saturated ground, one paint, one signal yellow, and ink on paper for the record.

### Primary
- **Track Blue** (`track`): the ground of every landing section, the header, the blue band at the top of each working screen, and lane strips inside working screens. On white sheets it is the colour of links, focus rings and the "live" status line, because yellow would vanish there.
- **Timing Yellow** (`time`): the running clock, the finish line, the measured time beside a bar, the paid station in the route diagram, the measured second on the health lane, and two actions: Send and Protect. Nothing else is filled with it.

### Neutral
- **Lane Paint** (`paint`): lane lines, ruler ticks, bars, number plates, lamps, outlined controls and all text on the track. At half strength (white at 50%) it draws the thin 2 px dividers inside the blue band and the header's hover underline.
- **Published Wash** (`published`): the solid part of a published range bar. A paler paint that says "not ours to time".
- **Track Shade** (`track-deep`): the footer, the infield lane (Reactive Network, between the two chains) and pressed or hovered track areas.
- **Track Tint** (`track-pale`): row hover on results tables, the tint on a newly landed rescue row, and the ground of code blocks.
- **Sheet White** (`sheet`): results sheets and the bodies of working screens.
- **Ink** (`ink`): text on sheets and on yellow; 3 px table head rules and control borders on sheets; the fill of numbered plates on sheets.
- **Soft Ink** (`ink-soft`): secondary notes, captions under values and inline labels on sheets.
- **Table Rule** (`rule`): 1 px row rules on sheets, disabled control borders, and the underline of a plan value at rest.
- **Warn Umber** (`warn`): slow or waiting states, as a 3 px outline and text, on sheets only.
- **Stop Red** (`stop`): failed or problem states, as a 3 px outline and text, on sheets only.

### Named Rules
**The Measured Yellow Rule.** Yellow means two things only: a time we measured, or the page's main action. The main actions are Send and Protect. "Announce again", which sends a stuck transfer's order a second time, counts as Send. Other primary actions (Deposit, Withdraw on Pool) are ink. A figure we computed, such as a what-if amount or a preview, is never yellow; it is paint on the track and ink on a sheet. On the track, measured seconds are yellow text. On a white sheet, yellow text would vanish, so measured seconds are ink on a small yellow plate. The focus ring, text selection and caret on the track are also yellow so they show on blue; on white sheets they switch to track blue. Never use yellow for navigation (the current page is underlined in white), emphasis, secondary actions or decoration.

**The Ink On Paper Rule.** Status colours (warn, stop) live on white sheets as outlines and text. They are never fills, and never appear on the blue track.

## Typography

**Reading Font:** Parkinsans (with Avenir Next, Segoe UI, sans-serif)
**Track Voice:** Big Shoulders, 800, uppercase with open letter spacing (with DIN Condensed, Arial Narrow)
**Plate Font:** Big Shoulders Stencil (numbered plates only)
**Code Font:** ui-monospace stack, for addresses, hashes and code

**Character:** Parkinsans is round and easy to read, and carries every sentence. Big Shoulders is the narrow scoreboard face of a stadium. It speaks only for plates, lane names, times, plan values and the action labels.

### Hierarchy
- **Display** (700, `step-4` up to 5rem, 1.04): one page headline per screen, top left. About 13 to 19 characters wide on the landing.
- **Headline** (700, `step-3`, 1.04): section heads on the track and on sheets.
- **Title** (500, `step-1`, 1.4): the lead paragraph under a display headline (max 62ch), and the plan sentence on Rescue (max 60ch).
- **Body** (400, 1.0625rem, 1.5): all reading text. Numbers use tabular figures everywhere, so columns line up.
- **Label** (600 to 700, 0.875rem): ruler numbers, lane captions, table heads, field labels, captions under plan values.
- **Clock** (Big Shoulders 800, up to 7.25rem, 0.82): the running clock, in fixed-width digit cells so it does not shiver. The live health in Rescue's loan box uses the same face at up to 5.75rem.
- **Time mark** (Big Shoulders 800, up to 5.25rem): the measured time beside a finished bar, with its unit and status in uppercase.
- **Plan value** (Big Shoulders 800, 2.75rem, 1): the number inside a plan unit, typed or stepped.
- **Track voice** (Big Shoulders 800, uppercase, 0.03 to 0.05em spacing): lane names, sheet titles such as Results, the Send and Protect labels, times in tables.

### Named Rules
**The Two Voices Rule.** Sentences are Parkinsans. Times, plates, lane names and plan values are Big Shoulders. Never set a sentence in Big Shoulders, and never set a measured time in Parkinsans. A short note under a time (such as how a transfer was paid) goes back to Parkinsans.

**The Seconds Rule.** Write time as a duration with a spaced unit ("2 s", "8 to 20 s"). No calendar dates and no clock times appear anywhere in the UI.

## Layout

Full-width bands inside a 90rem frame, with side margins that grow with the screen (`edge`). The track's lanes share one grid: the plate column (3.375rem), the caption column (10.5rem), then the course, which spans 0 to 20 s by default.

Lane height is clamp(6.75rem, 13.8vh, 8.25rem) by default. On the landing page the lanes are shorter, clamp(5rem, 8.8vh, 8.25rem), so at 1440x900 the first screen holds the headline, the clock, the ruler, the three lanes and the send row. The histogram lanes on Proof are 13rem tall, and their squares shrink so the tallest column always fits.

The landing is one blue track band: the headline ("If it happens there, it's paid here."), one plain line, Send and Pay when, the clock with one sentence and the run's three links, then a ruled row of four events (You send, A loan falls, A price moves, A result comes in), each with its measured time, over three lanes on a 0 to 4 s ruler. Real runs of each kind replay in turn at real speed; Reactive Network is the wider middle lane every run's path crosses. Then one white sheet: what Clearline does as a ruled list named by the event that sets each off (Send, Pay when, Rescue, Earn, Build: a name in the track voice, one sentence, one outlined action each) and the measured proof in one sentence with links to Proof and Build. Everything else (the latest transfers, how it works, the slow outcomes, the solver comparison) lives on Proof and Build. Working screens (Send, Rescue, Proof, Pool) open with a blue band that carries the display headline, then continue on white sheets. Pool's band puts the headline on the left and three live figures on the right (In the pool, One share, Confirming): Big Shoulders numbers in lane paint under a 4 px paint rule, split by 2 px half-strength dividers, never yellow, because they are computed. Then the liquidity lanes on a USDC ruler, the Live sheet of LP deposits and withdrawals, and one recorded withdrawal on the time ruler. A visitor's own transfer appears there as a blue lane strip. Sheets use two equal columns that become one column below 56rem. Rescue's band puts the headline on the left and the loan box (DEMO LOAN, LIVE; YOUR LOAN, LIVE once the visitor has a loan) on the right (19 to 25rem wide), then the four-step track across the full width. Pay when's band is laid out the same way, with an ETH/USD, LIVE box (the price, its feed, EventTrigger's lamp, the last measured payout); its sheet holds the numbered steps, the rule read back as a ruled list, and the result on a blue lane strip.

Build is a reading page: one column up to 64rem wide, with prose kept to about 70 characters a line.

Responsive changes:
- Below 60rem the lane caption moves beside the plate, the course takes the full row, minor ruler labels drop, and the drawn payment path between lanes is hidden so it never crosses a caption. Rescue's band becomes one column.
- Below 44rem the header wraps: the wordmark and the status light and the Connect wallet button share the first row, and the six nav links spread across the second, in one row.
- Below 40rem the send row stacks into full-width controls; results tables restack each row with inline labels; Rescue's step track becomes two by two; the plan units stack in one column with their arrows turned to point down.

### Named Rules
**The Clear Label Rule.** A label never sits under a stroke. If a line or path would run through a label, move the label above or below it. On the landing's replay, the path leaves the send's tick upward or downward; that tick's label and the infield's label sit on the other side. Ranges carry their label above the hatching.

## Elevation & Depth

None. The system is flat: no box shadows, no blur, and no gradients except the hatching that marks a range and the half-filled lamp. Depth comes from changing the ground (track blue, then white sheet, then track shade in the footer) and from line weight:
- 4 px lane paint for lane lines and the top of the step track.
- 3 px ink for heavy rules and control borders on sheets; 3 px paint for control borders on the track.
- 2 px half-strength paint for thin dividers inside the blue band.
- 1 px rule colour for table rows on sheets.

### Named Rules
**The Flat Track Rule.** If a surface needs separating, change the ground or draw a rule. Never lift it with a shadow.

## Shapes

Square everywhere (`rounded.none`). Bars are square-ended rectangles. Controls and boxes are rectangles with a 3 px outline. Plates are squares. Lamps are 0.75rem paint squares that are filled, half-filled or hollow. Icons are drawn on a 20 px grid with a 2 px square-capped, mitred stroke, to match the lane paint; the minus and plus on step buttons are drawn this way, not typed as characters. A run longer than the course is cut with a slanted break in the bar rather than shrunk.

### Named Rules
**The Hatched Range Rule.** A range is hatched lane paint (-55deg stripes, 4 px paint at half strength, 13 px period), square-ended, with no outline. Its label sits above the band so the hatching runs uncovered. Never draw a range as an outlined box.

## Components

### Buttons
- **Shape:** square, 3 px border.
- **Send (track):** timing-yellow fill, ink Big Shoulders uppercase at 1.875rem, 3.5rem tall. Hover turns it white. Pressing nudges it 2 px down. When disabled it goes hollow with a white outline, like any stretch of track that is not a measurement.
- **Send and Protect (sheet):** full width, 3.75rem tall, yellow with an ink border, Big Shoulders at 2rem. Hover inverts it to ink with yellow text. Disabled is white with a rule-coloured border. On Rescue this is the page's one action at every step: without a wallet it connects first.
- **Primary, not Send (sheet):** the same shape in ink with white text; hover turns it track blue. Used for Deposit and Withdraw.
- **Secondary (sheet):** white with a 3 px ink border, Parkinsans 700. Hover fills it with ink.
- **Outline (track):** transparent with a 3 px white border. Hover fills it white with blue text. Used for swap and "Send another".
- **Step buttons (sheet):** 2.625rem by 2.25rem, 3 px ink border, white, with a drawn minus or plus. Hover fills ink. Disabled turns the border rule-coloured.
- **Transitions:** background and colour only, 160ms on cubic-bezier(0.16, 1, 0.3, 1).

### Inputs / Fields
- **On the track:** 3.5rem boxes with a 3 px white border, no fill, weight 700. Focus is a 3 px yellow outline set 3 px out.
- **On sheets:** 3.5rem boxes with a 3 px ink border. Focus is a 3 px track-blue outline set 3 px out. Segmented choices share one ink border with ink dividers; the pressed segment fills ink.
- **Plan value:** a borderless Big Shoulders number with a 3 px rule-coloured underline. On focus the underline turns track blue. Up and down arrow keys step it.
- **Slider (track):** a 4 px white bar with a 1.5rem square white handle edged in track shade.
- **Problems:** a 3 px stop-red outline with red text on sheets; a white plate with ink text on the track. Waiting uses warn umber the same way.

### Status lines (sheet)
A 3 px outlined box with bold text: ink by default, warn umber while waiting, track blue while live.

### One Button, Two States
An action that writes to a chain (Send, Protect, Deposit, Withdraw, Announce again) never connects a wallet itself, and is never shown dead beside a Connect button. Until a wallet is connected, a Connect wallet button stands in the action's place, at the same size: on the track in lane paint with blue text (never yellow), on sheets in ink. Once connected, the action takes its place. The header also offers Connect wallet.

### Progressive Disclosure
A working screen shows what a visitor needs to act and nothing more: on Send, the form, what they receive and when it arrives. The rest (the fee's rule, the instant limit, the refund) sits under a "Details" toggle: a track-blue underlined label in Parkinsans 700 that opens a ruled facts list in place. Sections that only matter once something exists (the visitor's own lane, their history) appear only then.

### Navigation
The wordmark in the track voice at left. Six links at right, Send, Pay when, Rescue, Pool, Proof and Build, in Parkinsans 600, never wrapping inside a label. Hover shows a 3 px half-strength white underline; the current page has a full white underline. Then the status light ("Transfers live", "Transfers live, funds low" or "Transfers paused") and the wallet control: "Connect wallet" when none is connected, the address when one is. A 4 px white rule closes the header like the first lane line.

### Lamps
A 0.75rem square with a 2 px white border. Filled means fully working, half-filled (lower half) means limited, hollow means it cannot act. The route lamp in the header reads open, low or closed. The guard lamp on Rescue reads: filled while the guard follows every price, half while it rests, hollow when it cannot act.

### Results Sheet
White sheet, ink text. Title in the track voice, with a summary sentence beside it. The table head sits on a 3 px ink rule and rows sit on 1 px rules. Times are Big Shoulders 800 at 1.75rem. Transaction hashes are track-blue links in the code face. Row hover tints track-pale. A row header (the first cell of a row) looks like an ordinary first cell in weight 600; the heavy rule is only for column heads. Live result rows add how the transfer was paid, in small Soft Ink Parkinsans under its time, when it was not paid at once. On a phone that note moves into the row's route line.

### The Lane (signature)
A full-width row ruled by 4 px paint: number plate (white square, blue stencil numeral), caption (lane name in the track voice, small reading text under it), then the course. A measured run is a white bar growing one second per second from 0. When it lands, a 6 px yellow finish line crosses the lane at the measured time with one stepped flash (420ms, two steps), and the yellow time mark appears beside it. Steps inside a recorded run are 3 px track-blue cuts in the bar. A published figure is a paler solid bar up to its earliest claim, then hatched up to its latest. An event on a chain is a 4 px white tick at its second, with its label beside it.

### The Plan Strip (signature)
Rescue's plan is three plan units in a row (Reserve, Act below, Restore to), joined by drawn arrows. Each unit is a 3 px ink box holding a label, the value in the track voice (typed, or changed with the step buttons), and a short Soft Ink caption. Under the strip, the plan sentence reads the plan back in one plain sentence at title size. Changing a value updates the sentence and the preview at once, with no easing.

### The Preview Box
A 3 px ink box beside the plan. A heading, the current price, then a ruled list of what a rescue would do: labels in Soft Ink on the left, values in bold on the right, big values in Big Shoulders at 2.25rem. Rows sit on 1 px rules under a 3 px ink top rule. The measured seconds show as an ink time mark on a yellow plate. The yellow Protect button closes the box.

### The Step Track
Four numbered steps across the blue band (Connect, Your loan, Your plan, Protected), under a 4 px white rule and split by 2 px half-strength dividers. Each step opens with a 2.375rem stencil plate in a 3 px white outline. A finished step's plate fills white with a blue numeral. The next step's name is underlined 3 px in white, like the current page in the header.

### The Decision Plate (signature)
Where a run's path crosses the Reactive infield, a 1rem paint square marks the decision, and beside it a paint plate in track-shade text says what was tested ("deposit seen", "health under 1.30", "$1,636.13 < $1,638.43", "outcome = YES"). It appears when the path reaches the infield, with the same single stepped flash as the finish line (yellow for 420 ms), and sits on the side of the node the path does not use. When the money comes from the chain the event was not on, a 2 px dashed half-strength line runs from a small paint square ("USDC held here") in that chain's lane up to the node, drawn at the decision. The infield's crossing point is drawn halfway, not timed: Lasna's clock is not synchronized with the L2s'.

### Ticks With One Stroke
On a recorded run drawn on the track (the withdrawal that waited, on Pool), each event is a 4 px white tick at its second. A tick runs only into the half of the lane its label is in, above or below the middle, so each label has one stroke. A label that would reach the finish line sits on the left of its tick. The measured stretch between two events is solid paint, ending at the yellow finish line and time mark; on a phone the mark's status goes under its seconds, and tick labels shorten to one word.

### Numbered Plates on Sheets
On a reading page, a sequence of steps opens each step with a 2.5rem ink square holding a white stencil numeral. The order of the plates is the order things happen in.

### Code Blocks
Code-face text at 0.875rem on track-pale, under a 3 px ink top rule and over a 1 px rule. Long lines scroll sideways rather than wrap.

### The Judge's Hairline (signature)
On fine pointers, a 2 px white line follows the cursor across the timed lanes and shows the time under it on a small white tag in ink. Every mark it passes opens its transaction.

### The Clock
Big Shoulders 800 in timing yellow, ticking in tenths in fixed-width cells. The tenths drop once the transfer lands.

### New Arrivals
A rescue that lands while the page is open lights up once. Its table row flashes yellow in one stepped flash (420ms, two steps), then stays track-pale until seen. The tag in the loan box (DEMO LOAN, LIVE; YOUR LOAN, LIVE once the visitor has a loan) is a white plate with blue text and flashes the same way. With reduced motion the flash is skipped.

## Do's and Don'ts

### Do:
- **Do** take every time and amount on screen from a recorded transfer or rescue, or a live chain read, and let each mark open its transaction.
- **Do** draw time to scale on the shared ruler, so one second is the same length in every lane.
- **Do** use 4 px paint for lane lines on the track, 3 px ink for heavy rules and control borders on sheets, 2 px half-strength paint for dividers in the blue band, and 1 px rule colour for table rows.
- **Do** put measured seconds on a yellow plate in ink when they sit on a white sheet.
- **Do** move a label above or below any line that would cross it.
- **Do** switch focus rings and selection to track blue on white sheets.
- **Do** keep motion linear and true to the clock: bars grow one second per second, the clock ticks in tenths, values change without easing.
- **Do** write plainly and specifically: say what happened, with the number.

### Don't:
- **Don't** use timing yellow for anything except measured time, Send and Protect.
- **Don't** make a computed figure, such as a what-if amount or a preview value, yellow.
- **Don't** set yellow text on a white sheet; use the yellow plate.
- **Don't** outline a range; hatch it.
- **Don't** round, shadow or blur anything.
- **Don't** show calendar dates or clock times; show durations in seconds.
- **Don't** ease or bounce motion; the only accent is the single stepped flash when something lands.
- **Don't** set sentences in Big Shoulders or put status colours on the blue track.
