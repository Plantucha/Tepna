---
bump: minor
type: fixed
brief: none
---

ECGDex keeps the motion of a night in its true epochs when the strap file has absent rows. Before, each absent stretch moved all later motion, posture and chest breathing to an earlier time, and the last epochs of the night had no value.

An epoch with too few rows now has no motion value, and the export names the reason `low-acc-coverage` in `motionIndexReason`. `motionObservedPct` gives the share of the night that the rows cover. Both fields are present only when rows are absent inside the stream. A file with no absent stretch gives the same export as before.

A stretch counts as absent when two rows are more than 1 second apart.
