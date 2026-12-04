---
bump: patch
type: fixed
---

The MotionDex node-export keeps the reason of each refused epoch (Tern batch 110 A3).

The engine writes `low-coverage` or `blanking-run` on a refused epoch. The export dropped it, so a refused epoch read like an accelerometer that never recorded. Each `activitySeries` entry now has a `reason`, null on a measured epoch.

The export also carries `lowCoverageEpochs` and `blankedEpochs`. No reader used `lowCoverageEpochs` before.
