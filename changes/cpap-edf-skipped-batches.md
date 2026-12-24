---
bump: patch
type: fixed
---

The live CPAP recorder skips a batch that holds only one of flow and pressure, or a different number of samples of each. The EDF has no gap at that place, so every later sample stands too early. A `_SKIPPED.txt` file beside the recording now gives the place, the device start time and the two sample counts of each skipped batch. The recorder writes the row at the skip, so a session that ends without a close keeps it. The night report gives the total of the night.
