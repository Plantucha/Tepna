---
bump: patch
type: changed
brief: none
---

The breathing rate that ECGDex reads from the chest accelerometer ("ACC Resp Rate") moves from `experimental` to `heuristic`. A check against a reference rate did not support a higher grade: a constant rate came closer to the reference. The method and its numbers do not change.
