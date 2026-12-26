---
bump: patch
type: fixed
nodes: [PulseDex, OverDex]
---

OverDex and Data Unifier now give the same RMSSD as PulseDex for a file with removed beats. Before, they lost the place of each removed beat, and counted the beats on each side of it as neighbors. RMSSD and pNN50 could then be too high. The export also gave a count of 0 zero beats when the parser had removed some. It now also says when the file has no blocker column, and how many interval cells held no number.

A CooSpo or Wahoo file now gives a warning when no row proves the order of day and month. The two readers also refuse a motion, PPG or ECG file of the same device.

A Withings watch file holds single SpO₂ readings, not a night. OverDex and Data Unifier now say that this is the reason for no OxyDex export.
