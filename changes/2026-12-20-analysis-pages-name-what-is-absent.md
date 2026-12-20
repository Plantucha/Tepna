---
bump: patch
type: fixed
brief: none
---

The CSV of the sensor-trio power page now has one column for each target that the page computes: 0.5, 0.25 and 0.15 bpm. It named a target of 1.0 bpm, which the page never computes, and it left out two real targets. A target that no window count reached now reads `not-reached`, not an empty cell.

The respiration analysis page no longer reads an epoch with no rate as 0 breaths per minute in its pair helpers. No present run sent such an epoch, so no published figure changes.
