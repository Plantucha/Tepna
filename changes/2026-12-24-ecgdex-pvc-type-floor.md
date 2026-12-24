---
bump: patch
type: fixed
---

**ECGDex no longer refuses a PVC because of the rhythm it makes.** `computeSQI` scores each beat with a term that compares its interval with the two beside it. A PVC makes a short interval and then a pause. These intervals pulled the score of the PVC and of the next beat down to the type floor of 0.55. The second pass of `classifyBeats` then typed the PVC `U`. On a made-up ECG at 130 Hz with noise of ±225 counts, 9 of 16 PVCs read `U`.

`computeSQI` now also returns `sqiType`. For a beat that the second detector matched and that has an interval from 300 ms to 2000 ms, `sqiType` drops the rhythm term. For each other beat, `sqiType` equals `sqi`. `classifyBeats` and `ECGMorph.analyze` read `sqiType` at the type floor when a caller gives it. `sqi` does not change.

On the same ECG, all 16 PVCs read `V`, and the 108 normal beats read `N` before and after the change. A false peak that the second detector did not match keeps its `sqi` and its old type.
