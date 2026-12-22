---
bump: patch
type: fixed
brief: none
---
HRVDex compares a reading with the days before it. The SDNN z-score and the Recovery Index no longer hold the reading in its own baseline, so their alerts can fire on the fourth measured day. The day-to-day rMSSD change uses the latest reading of the day before, and a blank row no longer hides it. A window holds spot readings or all-night readings, never both. The "last 7 days" view and the day span count calendar days. The CV is correct when the file gives Mean RR in seconds. In the cross-night block a reading with no beat count weighs the same as the others, and the headline names the unit of the block.
