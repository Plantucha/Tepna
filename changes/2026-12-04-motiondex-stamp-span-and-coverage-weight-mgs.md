---
bump: patch
type: fixed
---

MotionDex no longer counts a burst of rows at one stamp as coverage (Tern batch 175, F1 and F2, MX-3). The cross fold weighs a night by what it measured.

The two coverage floors counted rows and never asked where the rows sit. Twenty epochs of duplicate stamps published `supineFrac 0.5`. `bodyPosition` and `actigraphy` now also refuse an epoch whose stamps span under the floor share of its own length. One sample interval of slack lets an epoch cut at the edge pass. The refused epoch carries the reason `low-coverage`.

The node-export carries `coveredFrac`, the share of 30 s epochs the floors kept. It is null when no epoch grid exists. The cross fold weighs each night by that share, with a 0.05 floor, and states `coverageWeighted: true`. A night with no `coveredFrac` is unmeasured and carries `weightAbsent`. It no longer enters at weight 1.

The export now reads `blankedEpochs` as null with `blankedEpochsReason` when no usable ACCRUNS sidecar arrived (Tern batch 187 F1). The reason is `no-runs-sidecar` or `sidecar-empty`. A sidecar that states its rule keeps a measured count, zero included. A 0-byte sidecar reached the parser as an empty string, which the caller read as no sidecar. It now reaches the parser.

`computeHash` moves, so I regenerated the MotionDex fixtures.
