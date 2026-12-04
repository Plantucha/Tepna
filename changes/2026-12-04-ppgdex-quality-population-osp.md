<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [PpgDex]
brief: none
---
Publish the population behind every PpgDex quality figure, and keep a sub-1 ms² band.

A beat no inertial sample reached has no motion score. `motionAt` answers a numeric 0 for an
unreached cell, and the score read that as perfect stillness, so an inertial blank gave every beat
inside it full motion credit. Such a beat scores `null` and leaves the population. `nBeatsScored`,
`nBeatsMotionUncovered` and `nBeatsMotionExamined` ride beside the three figures they explain, and
the motion share now divides the beats the gate could read.

Three states reach a zero beat count, and one sentence spoke for all three. A record with no usable
optical column, a detector that places nothing and a vote that drops every cluster each name
themselves, and the cause rides beside the exported count as `beatsReason`.

The display rate carries the set it rests on: `hrBasis` names the arm and `hrAcceptedBeats` counts
the accepted intervals, as every epoch already did.

A span runs first beat to last, so a beatless stretch counted as support. `coveredSpanSec` and
`maxBeatGapSec` travel beside the span, per epoch and per record. The values keep their bands,
because reduced coverage annotates.

A band under 1 ms² keeps three significant figures. `Math.round` published a 0.498 ms² band as 0,
which reads as a band with no power in it.

A record with no inertial stream keeps its numbers byte-for-byte.
