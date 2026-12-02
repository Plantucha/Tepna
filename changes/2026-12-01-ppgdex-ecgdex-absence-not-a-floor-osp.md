---
bump: patch
type: fixed
brief: none
---

PPGDex and ECGDex stop reading three absent inputs as numbers.

A multi-channel optical layout with no sample count now derives NO site. It no longer labels a 3-LED wrist pleth `finger`. The replication scan ran zero comparisons, and its verdict stood.

An `autonomic_surge` whose amplitude nobody measured now states `conf: null` in both cardiac nodes. It gave the 0.45 floor, which a real 0 bpm surge earns. The PPGDex event builder rounds `conf` through the nullable rounder, because `r2(null)` is 0.

The two O2Ring sentinel counters read null where no sentinel pass ran. That is every wrist recording. The fix is at three places: the producer, the quality projection, and the fold that sums them over fragments.
