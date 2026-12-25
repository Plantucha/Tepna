---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---

An absent pulse no longer removes a true desaturation from the ODI.

The artifact check of the oximetry lane counted an absent pulse value as a dead pulse. A night with no measured pulse thus showed an ODI of 0. A gap in the pulse near each event had the same effect. The check now counts only a measured pulse. The device value -1 is absent. A measured 0 or a value above 220 bpm is still a dead pulse.

When a session has no measured pulse, the lane says so. The card gives the number of desaturations that had no pulse check.

One absent SpO₂ value (-1) near the start of an event no longer reads as a fast fall. It removed that event as an artifact.
