---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---

An absent pulse no longer removes a true desaturation from the ODI.

The artifact check of the oximetry lane counted a missing pulse value as a dead pulse. A night with no measured pulse, or with a gap in the pulse near each event, thus showed an ODI of 0. Only a measured pulse now counts in the check. The device value -1 is absent. A measured 0 or a value above 220 bpm is still a dead pulse. When no pulse was measured, the lane states it, and the card gives the number of desaturations that had no pulse check.

One missing SpO₂ value (-1) near the start of an event no longer reads as a fast fall. It removed that event as an artifact.
