---
bump: patch
type: fixed
---

GlucoDex names the coverage of each day row (G4, residue row `2026-12-02-glucodex-a-day-row-publishes-tir-from-thirty-minutes`).

A day with 35 minutes of readings published a TIR of 100 % and gave no sign of how little it covered. Each day row now carries `coveredFrac`, the measured readings over the cells a full day holds. It is null when the rate is unmeasured. The row still carries `n` and `nMeasured`.

`computeHash` moves for the GlucoDex bundle, so I regenerated its fixtures.
