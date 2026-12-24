---
bump: patch
type: fixed
brief: none
---

ECGDex no longer reads a cadence of 0 for a minute in which the accelerometer gave no samples. That minute now has no value, with its cause.

Before, those minutes counted as sitting still. A walk of 35 minutes with a long hole after it could read as an overnight record. The zone shares now use only the minutes with a cadence. A minute with a small hole gives steps per minute over the seconds it has.
