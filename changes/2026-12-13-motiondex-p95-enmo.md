---
bump: patch
type: added
brief: none
---
MotionDex publishes the 95th percentile of per-sample ENMO as `p95EnmoG`. The value reads the samples of the covered epochs, the same population that `meanEnmoG` averages. The node-export carries it under `motion`, beside the MET-3 statistics.

The percentile interpolates linearly between order statistics at rank (n − 1)·0.95, as numpy does by default. A comparator that reads the same samples therefore reads the same value. A night with no covered sample reads null, and `accelStatsReason` names the reason.

The registry grades the id `experimental`, as `meanEnmoG`, because the node runs no autocalibration step. The benchmark pilot asked for the value (board decision #15181).
