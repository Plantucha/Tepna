---
bump: patch
type: fixed
---

`nsrr-adapter.js` wrote `motion: 0` on every adapted row, so OxyDex published `sleepEff 100.0` for a
dataset that has no accelerometer channel at all. The adapter now writes `motion: null`, and the
existing `_motionAbsent` seam states the absence.

A PSG EDF carries no motion signal, and `computeMotionSleep` counts a row quiet when `r.motion === 0`.
Both absence detectors were blind to a manufactured zero by construction: `_motionAbsent` needs the
column to hold no finite value, and `_motionColumnStuck` resets its run on every zero deliberately,
because a healthy night is over 98 % zero. So `_motionUnusable` stayed false and no flag reached the
reader. `null` satisfies neither `> 0` nor `=== 0`, so the seam now fires.

Measured 2026-12-01 over 7200 adapter rows at 1 Hz, three arms that differ only in this column, through
the real modules in a vm realm (no corpus, no record id, no network):

| arm | motSleep | motionPct | wasoMin | motionColumnAbsent |
|---|---|---|---|---|
| `motion: 0` (before) | `sleepEff 100` | 0 | 0 | not set |
| `motion: null` (now) | **null** | **null** | **null** | **true** |
| control, 1.8 % nonzero | `sleepEff 98.2` | 1.8 | 2.2 | not set |

The manufactured night therefore read BETTER than a measured still night, and raised no flag a reader
could catch. No NSRR tool consumes the motion family, so no analysis number moves; the OxyDex surface
that reads an adapted night does.

`tests/dex-tests.js` gains one group, 15 assertions. The absent arm runs on the adapter's own rows, so
a regression to a literal 0 reds it: the hand plant restored `motion: 0` and 5 of the 15 assertions
went red. Arm 2 keeps the old number as the cost of the former writer, and the control arm proves the
suppression is conditional and not a blanket refusal.

The same cascade was already removed from the CSV path at `parseCSV` and from the rows path at
`_oxyEnsureRows`. This was the third writer.
