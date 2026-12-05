<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: added
nodes: [OxyDex]
brief: none
---
Every OxyDex night names the longest stretch where its SpO2 column held one value.

A frozen SpO2 run stayed in the measured basis, and nothing named it. One frozen hour at 97 per
cent halves the ODI-4 rate, and two frozen hours at 88 per cent publish a T90 fraction over half
the night. A reader saw neither the run nor its length.

`_spo2RunCensus` measures the longest identical-SpO2 run over the measured series.
`spo2RunLongestSamples`, `spo2RunLongestSec`, `spo2RunPulseFrozen` and `spo2RunPulseSamples` ride
beside the figures they explain. An absent sample ends a run rather than bridging it, because a run
is a claim about one continuous measured stretch. Under a minute of measured samples the census
reaches no verdict, and `spo2RunCensusUnknown` says so.

The census subtracts nothing. `nSpo2`, the ODI basis, the T90 fraction and the CT dwell keep every
second they had. The corpus says why: over 49 O2Ring files, 126 identical-SpO2 runs reach 600
seconds, and in every one of those 126 the pulse lane still moves. A healthy sleeper holds one
value for an hour.

`spo2ColumnStuck` therefore needs BOTH lanes. The optical channel must freeze, and the pulse lane
it drives must freeze with it over the same span. That arm fires on no night of this corpus by
design: it names the shape of a dead optical front end, and it cuts nothing today.
