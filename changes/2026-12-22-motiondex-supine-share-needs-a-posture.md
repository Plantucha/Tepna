---
bump: patch
type: fixed
brief: none
---

MotionDex gives no supine share when no epoch has a known posture. The tile had shown "Supine time 0%" for a strap that was off, for noise, and for a stream in the wrong unit. The tile and the export now give the reason `no-known-posture`. When some epochs have no known posture, the tile gives their share beside the value. A stream that did not arrive now has no row count, in place of a count of 0.
