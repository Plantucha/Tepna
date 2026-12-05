<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [Integrator]
brief: none
---
A shared window must be real before the HRV consensus publishes a divergence, and the reconciled
mean names its population.

Two sources that overlap for 20 minutes of an 8 hour night describe DIFFERENT periods. The block
published a divergence percentage over them, and the card called the disagreement a measurement. A
discontinuity refuses, so the percentage is `null` with the reason `shared-window-too-short`, the
quality reads `incomparable`, and the note states the shared minutes and the share they cover.

The floor sits at half of the SHORTEST source record. Over 82 real overlapping HRV pairs the shared
window covers at least 92.8 per cent of the shorter record, so the floor refuses no real pair. The
share of the LONGER record falls to 14.9 per cent, because one node often records a short stretch
inside another node's night, so the longer span is the wrong denominator.

`sharedWindowMin`, `sharedWindowShare` and `sharedWindowReason` ride beside the figure they explain.

The reconciled RMSSD is an inverse-variance mean, and a source with no per-epoch series carries no
weight. The mean read as if every source stood behind it. `weightedMeanN`, `weightedMeanOf` and
`weightedMeanExcluded` publish the population, each excluded source names its reason, and the card
line states the count.

A block whose sources share a full window keeps its numbers byte-for-byte.
