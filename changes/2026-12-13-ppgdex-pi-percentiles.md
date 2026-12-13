---
bump: patch
type: added
brief: none
---
PpgDex publishes the 5th, 50th and 95th percentiles of the per-epoch perfusion index (MET-10a). The rich node-export carries `piP5Pct`, `piP50Pct` and `piP95Pct` under `quality`, with `piEpochs` and `piPercentileReason` beside them.

The population is the epochs whose own span gave a finite index. The percentile interpolates linearly between order statistics at rank (n − 1)·q, as numpy does by default. A night with no epoch, or with no finite epoch index, reads null, and the reason names the cause.

The registry grades the three ids `measured`, as the perfusion index itself. The benchmark pilot asked for the values (board #15054, item 10).
