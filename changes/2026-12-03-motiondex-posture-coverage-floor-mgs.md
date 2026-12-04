---
bump: patch
type: fixed
---

MotionDex `bodyPosition` no longer counts an epoch as covered on its first sample (Tern batch 117 M1, M3).

A dropout with one sample per epoch published `supineFrac 1` and a `posture_change` event. The posture block now applies the coverage floor that `actigraphy` reads. A refused epoch is `unknown` with the reason `low-coverage`, and the night counts it.

The export carries `dwellCoveredEpochs` and `dwellLowCoverageEpochs` beside both shares.
