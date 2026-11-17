---
name: Clearline
description: USDC across chains in about two seconds, drawn as a race on a running track.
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
  control: "3.5rem"
  lane: "clamp(6.75rem, 13.8vh, 8.25rem)"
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
  lane-plate:
    backgroundColor: "{colors.paint}"
    textColor: "{colors.track}"
    typography: "{typography.plate}"
    rounded: "{rounded.none}"
    size: "3.375rem"
  results-sheet:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
---

# Design System: Clearline

## Overview

**Creative North Star: "Photo Finish"**

Clearline is a running track seen from above. Track blue covers the page; white lane paint, four pixels wide, rules it into full-width lanes, each opened by a stencilled number plate. Time is drawn to scale: a ruler runs across the top of the lanes, one second is the same length in every lane, and bars grow one second per second. Results are posted on white sheets in ink, the way a meet posts its results board.

The system is flat and square. Nothing is rounded, shadowed or blurred. Bars are solid lane paint with square ends; a range that is published rather than measured is hatched paint, never an outlined box. Timing yellow is rare on purpose: it marks measured time and the Send action, so wherever it appears the eye knows it is looking at a real result or the one thing to do.

Every figure is real. Times, amounts and transaction marks come from recorded transfers or live chain reads, and each mark opens its transaction. The UI shows durations, never calendar dates or clock times.

**Key Characteristics:**
- Track blue ground, white 4 px lane paint, white results sheets in ink.
- A shared time ruler: every lane measures the same course in seconds.
- Timing yellow for measured time and Send only.
- Big Shoulders (and its stencil cut) is the track's voice; Parkinsans is the reading voice.
- Zero radius, zero shadow, zero blur; ranges are hatched.
- Motion is clock-true and linear, with one stepped flash when a transfer lands.

## Colors

One saturated ground, one paint, one signal yellow, and ink on paper for the record.

### Primary
- **Track Blue** (`track`): the ground of every landing section, the header and the lane strips inside working screens. Also the link and focus colour on white sheets, where yellow would vanish.
- **Timing Yellow** (`time`): the running clock, the finish line, the measured time mark beside a bar, the paid station in the route diagram, and the Send button. Nothing else carries it as a fill.

### Neutral
- **Lane Paint** (`paint`): lane lines, ruler ticks, bars, number plates, outlined controls and all text on the track.
- **Published Wash** (`published`): the solid part of a published range bar, a paler paint that says "not ours to time".
- **Track Shade** (`track-deep`): the footer ground and pressed or shaded track areas.
- **Track Tint** (`track-pale`): row hover on results tables.
- **Sheet White** (`sheet`): results sheets and working-screen bodies.
- **Ink** (`ink`): text on sheets and on yellow; heavy 3 px table head rules and control borders on sheets.
- **Soft Ink** (`ink-soft`): secondary notes and inline labels on sheets.
- **Table Rule** (`rule`): 1 px row rules on sheets and disabled control borders.
- **Warn Umber** (`warn`): slow or waiting states, as a 3 px outline and text, on sheets only.
- **Stop Red** (`stop`): failed or problem states, as a 3 px outline and text, on sheets only.

### Named Rules
**The Measured Yellow Rule.** Timing yellow is measured time and the Send action, nothing else. "Announce again", which sends a stuck transfer's order event a second time, counts as Send. Other primary actions (Deposit, Withdraw on Pool) are ink. The global focus ring, text selection and caret on the track also use yellow so they stay visible on blue; on white sheets they switch to track blue. Do not use it for navigation (the current page is underlined in white), emphasis, secondary actions or decoration.

**The Ink On Paper Rule.** Status colours (warn, stop) live on white sheets as outlines and text, never as fills on the track.

## Typography

**Reading Font:** Parkinsans (with Avenir Next, Segoe UI, sans-serif)
**Track Voice:** Big Shoulders, 800, uppercase with open tracking (with DIN Condensed, Arial Narrow)
**Plate Font:** Big Shoulders Stencil (number plates only)
**Code Font:** ui-monospace stack, for addresses and hashes

**Character:** Parkinsans is round and readable and carries every sentence. Big Shoulders is the condensed scoreboard face of the stadium and speaks only for plates, lane names, times and the Send label.

### Hierarchy
- **Display** (700, `step-4` clamp to 5rem, 1.04): one page headline per screen, top left, max about 13ch on the landing.
- **Headline** (700, `step-3`, 1.04): section heads on the track and on sheets.
- **Title** (500, `step-1`, 1.4): lead paragraphs under a display headline, max 62ch.
- **Body** (400, 1.0625rem, 1.5): all reading text, tabular numerals globally.
- **Label** (600 to 700, 0.875rem): ruler numbers, lane captions, table heads, field labels.
- **Clock** (Big Shoulders 800, up to 7.25rem, 0.82): the running clock, in fixed-width digit cells so it does not shiver.
- **Time mark** (Big Shoulders 800, up to 5.25rem): the measured time beside a finished bar, with its unit and status in uppercase.
- **Track voice** (Big Shoulders 800, uppercase, 0.03 to 0.05em): lane names, sheet titles such as Results, the Send label, table times.

### Named Rules
**The Two Voices Rule.** Sentences are Parkinsans. Times, plates and lane names are Big Shoulders. Never set a sentence in Big Shoulders or a measured time in Parkinsans.

**The Seconds Rule.** Time is written as a duration with a spaced unit ("2 s", "8 to 20 s"). No calendar dates and no clock times appear anywhere in the UI.

## Layout

Full-bleed bands inside a 90rem frame with fluid side margins (`edge`). The track's lanes share one grid: plate column (3.375rem), caption column (10.5rem), then the course, which spans 0 to 20 s by default. Lane height is clamp(6.75rem, 13.8vh, 8.25rem) so the landing's first viewport holds headline, clock, ruler, three lanes, and the top of the results sheet.

The landing alternates track bands and white sheets. Working screens (Send, Results, Pool) open with a blue band carrying the display headline, then white sheets; a visitor's own transfer appears there as a blue lane strip. Sheets use two equal columns that collapse to one below 56rem.

Below 60rem the lane caption moves beside the plate and the course takes the full row; minor ruler labels drop. Below 40rem the send row stacks to full-width controls and results tables restack each row with inline labels.

## Elevation & Depth

None. The system is flat: no box shadows, no blur, no gradients except the hatching that encodes a range and the half-filled status lamp. Depth is replaced by ground changes (track blue to white sheet to track shade in the footer) and by line weight: 4 px lane paint, 3 px ink rules and control borders, 1 px table rules.

### Named Rules
**The Flat Track Rule.** If a surface needs separating, change the ground or draw a rule. Never lift it with a shadow.

## Shapes

Square everywhere (`rounded.none`). Bars are square-ended rectangles; controls are 3 px outlined rectangles; plates are filled squares; status lamps are 0.75rem paint squares, filled, half-filled or hollow. Icons are drawn on a 20 px grid with a 2 px square-capped, mitred stroke to match the lane paint. A run longer than the course is cut with a skewed break in the bar rather than shrunk.

### Named Rules
**The Hatched Range Rule.** A range is hatched lane paint (-55deg stripes, 4 px paint at half strength, 13 px period), square-ended, with no outline; its label sits above the band so the hatching runs uncovered. Never draw a range as an outlined box.

## Components

### Buttons
- **Shape:** square, 3 px border.
- **Send (track):** timing-yellow fill, ink Big Shoulders uppercase at 1.875rem, 3.5rem tall; hover turns it to paint; active nudges 2 px down; disabled goes hollow with a paint outline, like any stretch that is not a measurement.
- **Send (sheet):** full-width, 3.75rem, yellow with an ink border; hover inverts to ink with yellow text; disabled is white with a rule-coloured border.
- **Secondary (sheet):** white with a 3 px ink border, Parkinsans 700; hover fills ink.
- **Outline (track):** transparent with a 3 px paint border; hover fills paint with blue text. Used for swap and "Send another".
- **Transitions:** background and colour only, 160ms on cubic-bezier(0.16, 1, 0.3, 1).

### Inputs / Fields
- **On the track:** 3.5rem boxes with a 3 px paint border, transparent fill, 700 weight; focus is a 3 px yellow outline offset 3 px.
- **On sheets:** 3.5rem boxes with a 3 px ink border; focus is a 3 px track-blue outline offset 3 px. Segmented choices share one ink border with ink dividers; the pressed segment fills ink.
- **Problems:** a 3 px stop-red outline with red text on sheets; a white plate with ink text on the track. Waiting uses warn umber the same way.

### Navigation
Wordmark in the track voice at left, three links at right in Parkinsans 600 with a 3 px bottom border that appears in paint on hover, then the route status lamp and wallet control. A 4 px paint rule closes the header like the first lane line.

### Results Sheet
White sheet, ink text. Title in the track voice; summary sentence beside it. Table head sits on a 3 px ink rule, rows on 1 px rules, times in Big Shoulders 800 at 1.75rem, transaction hashes as track-blue links in the code face. Row hover tints track-pale.

### The Lane (signature)
A full-width row ruled by 4 px paint: number plate (white square, blue stencil numeral), caption (lane name in the track voice, small reading text under it), then the course. A measured run is a white bar growing one second per second from 0; on landing, a 6 px yellow finish line crosses the lane at the measured time with one stepped flash (420ms, two steps) and the yellow time mark appears beside it. Steps inside a recorded run are 3 px track-blue cuts in the bar. A published figure is a paler solid bar to its earliest claim, then hatched to its latest.

### The Judge's Hairline (signature)
On fine pointers, a 2 px paint line follows the cursor across the timed lanes and shows the time under it on a small paint tag in ink. Every mark it passes opens its transaction.

### The Clock
Big Shoulders 800 in timing yellow, ticking in tenths in fixed-width cells; the tenths drop once the transfer lands.

## Do's and Don'ts

### Do:
- **Do** keep every time and amount on screen sourced from a recorded transfer or a live chain read, and let each mark open its transaction.
- **Do** draw time to scale on the shared ruler, so one second is the same length in every lane.
- **Do** use 4 px paint for lane lines on the track, 3 px ink for heavy rules and control borders on sheets, 1 px rule colour for table rows.
- **Do** switch focus rings and selection to track blue on white sheets.
- **Do** keep motion linear and clock-true: bars grow one second per second, the clock ticks in tenths.
- **Do** write plainly and specifically: say what happened, with the number.

### Don't:
- **Don't** use timing yellow for anything except measured time and the Send action.
- **Don't** outline a range; hatch it.
- **Don't** round, shadow or blur anything.
- **Don't** show calendar dates or clock times; show durations in seconds.
- **Don't** ease or bounce motion; the only accent is the finish line's single stepped flash.
- **Don't** set sentences in Big Shoulders or put status colours on the blue track.
