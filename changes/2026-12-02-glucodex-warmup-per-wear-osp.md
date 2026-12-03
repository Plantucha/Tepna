---
bump: patch
type: fixed
---

GlucoDex tests the warm-up hour of every wear, and publishes what a suppression overwrites (GX-1).

The warm-up rule ran once, over the first hour of the file, over numeric cells only. A multi-wear export tested one wear and trusted the rest, so the second sensor opening hour reached the panel as measured glucose. A wear whose opening hour reads `Low` was no candidate at all, because a censored cell carries no number to average. The pass now runs at every wear boundary. It reads those boundaries from the gap runs alone. It accepts a censored opening block on the absence of a number.

The bound a suppressed hour must fall under is the hypoglycemia threshold of 70 mg/dL, not 55. The climb test is unchanged, so an opening hour that settles by less than 25 mg/dL stays measured.

A suppression used to erase what it suppressed. The grid carries no out-of-range flag afterwards, so `outOfRange` read 0 over a file that held six censored cells. The new `warmedOver` census counts them beside it, in cells and in minutes, in both exports.

A compression run collects its cells by value, so a cell the grid bridged sits inside it. The pass converted `FLAG.OK` alone, and the analysis mask admits a bridged cell, so the nadir of a rejected artefact survived into the record minimum. The run is now reclassified by membership.

A gap run of one cell counted in `gapMin` and not in `gaps`. Twelve single-cell holes published `gaps: 0` beside an hour of gap minutes. Every run of one or more cells is one gap now.

`mean([])` returns null. A caller that passed an empty list read a glucose of 0 mg/dL, and `isFinite(0)` cannot tell that from a measured reading. Every call site guards on length.

The `sensorActivePct` note named a numerator it does not have, and the compression note named bounds the code does not use. Both now state what the code does.
