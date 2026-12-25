---
bump: patch
type: fixed
brief: none
---

OxyDex no longer reads a night with no usable motion column as asleep from end to end. Wake needs a motion value, so such a night had no wake test. The Asleep / Awake strip of that night is now absent, and the export names the reason: `motion-column-absent` or `motion-column-stuck`. The night view says the same where the chart would be. An epoch with a pulse but no motion value is now unscored, never Asleep, and the view gives the unscored minutes. A night where each epoch has at least 15 motion readings exports the same bytes as before.

The cite of HR CV no longer says "motion-free". The function reads each second that has a pulse.
