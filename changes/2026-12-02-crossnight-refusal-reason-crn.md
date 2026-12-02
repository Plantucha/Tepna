---
bump: patch
type: fixed
brief: none
---
The cross-night envelope no longer labels a trend `stable` over 3 items. At n = 3 the Mann–Kendall test cannot reach significance, so the label is now `insufficient` below n = 4. A metric definition can also carry an optional `reason` getter, and the envelope then counts the absent items by reason in a new `refused` block. ECGDex states why it refuses the CVHR index: `short-record`, `ambulatory`, or the reason of the detector.
