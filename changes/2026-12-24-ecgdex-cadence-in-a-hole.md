---
bump: patch
type: fixed
brief: none
---

ECGDex no longer reads a cadence of 0 for a minute in which the accelerometer gave no samples. That minute now has no value, with its cause.

Before, those minutes counted as sitting still. The zone shares now use only the minutes with a cadence. A minute with a small hole gives steps per minute over the seconds it has.

ECGDex decides that a record is a walk when at least 30 % of the record has steps. The minutes with no cadence now stay unknown in that decision. If they can change it, the export gives `ambulatory: null` with a reason, and the page says so. The type of the record then comes from its length. An accelerometer that stopped early can no longer make a night read as a walk.
