---
bump: patch
type: fixed
brief: none
---

The GlucoDex clip check no longer calls a record clean when it could not judge it. Under 20 readings,
or with every reading at one value, `recording.clamp.detected` is now null with a reason and a count.
The quality card says that the check did not run.
