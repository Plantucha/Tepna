---
bump: patch
type: fixed
---

fix(tools): the effort study leaves a gap out of its figures, and counts each apnea that it cannot place

`tools/effort-event-window.mjs` holds the last value through a gap in the chest motion. The filter
then gives almost no effort there. An event could hold up to 20 % of such bins, and its median read
them as a still chest. Each bin within 2 s of a gap now leaves the event and the level of the night.
The tool refuses a stretch with under half of its bins left, with a reason of its own.

- An apnea that the clock companion does not cover is a refused row now. The old tool dropped it with no count.
- The output counts each event file that nobody can read.
- An apnea in a file with no start is a refused row too.
- The verdict gives the count of each refusal for each class.
- A chest record that never moves has its own reason.
- A run with no event exits 2. A FAIL is a completed run and keeps exit 0.

The committed record `analysis/published-numbers/effort-event-window-2026-12-19.json` is older than
this repair. Nobody ran the study again, because its nights are private.
