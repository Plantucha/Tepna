---
bump: patch
type: fixed
brief: none
---

The EEGDex spindle population publishes `coveredMin` and `stageCoveredMin` beside `eligibleMin`.
`eligibleMin` keeps its meaning, which is the span of the eligible epochs. `coveredMin` sums the
samples no counted flat run holds, which is the part the baseline read. `density` and `byStage` now
divide by the covered minutes of the night and of each stage. An epoch that holds a 20 s counted run
occupies 0.50 min of span over 0.17 min of read signal, so the old rate read low by that share:
one detection over that epoch reports 6.0 per minute and reported 2.0 before. The divisor is the
unrounded sum, because the published field carries two decimals and could read 0.00.
