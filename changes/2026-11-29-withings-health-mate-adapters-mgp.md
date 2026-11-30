<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: added
brief: WITHINGS-ADAPTERS-2026-11-29-BRIEF.md
---

The Data Unifier now reads a Withings Health Mate export: the mat's sleep stages and heart
rate, and the watch's sleep stages and SpO2 spot reads.

Four adapters detect four files. Every raw channel of that export shares the one header
`start,duration,value`, so each adapter reads the filename and uses the header only as the
guard that this is the block grammar. `withings-blocks.js` holds the grammar all four share,
and it registers no adapter of its own.

A new `sleepstage` signal type carries a vendor-scored stage series. It names two stage sets,
because two devices do not resolve the same thing. The mat reads four classes, and the export's
own night summary confirms its code table. The watch reads sleep or wake only: it reported no
REM at all over 1,508 shared nights, and four times the mat's deep minutes, and the two devices
agreed on 0.39 of the minutes. No frame the watch adapter builds carries the class `deep`.

Each adapter de-duplicates exact rows and reports the count. The vendor writes every `raw_bed_*`
row twice. Each stamp goes through `DexClock.parseTimestamp`, and each sample keeps its own
`offsetMin`, because the raw files carry two UTC offsets across a clock change.

Absence stays absence. A value the file does not carry reads `null`, and a measured zero stays
zero: a plausibility tripwire counts a zero heart rate and keeps it. The parser drops a row
with no readable stamp, counts it, and anchors it to no neighbour.

Each frame declares itself a vendor derivation and names its rung of the evidence ladder. A
vendor stage is heuristic here, and nothing in this repo holds it against a sleep study.
