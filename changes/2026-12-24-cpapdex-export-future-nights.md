---
bump: patch
type: fixed
brief: none
---

Leave a night with a future date out of the CPAPDex cross-night export.

One night with a wrong year moved the exported means and slopes. The export now leaves out each night that starts more than one day after the computer time. These are the nights that the 30-day tiles leave out. `crossNight.futureNights` gives the count. The night stays in the `nights` list.
