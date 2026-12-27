---
bump: patch
type: fixed
---

**PpgDex puts the seam of a backward host clock step at the right sample.** A row of the seam sidecar carries the host time after the step, but the time axis follows the device counter. On a made-up record of 20 minutes, a host step of −300 s at minute 10 put the seam at minute 5. A step of −900 s gave no seam at all.

`placeRecordedPpgSeams` now takes the host step off the stamp of that row and of each later row, up to the next device step. When the axis took a forward step, it has a hole there, and the stamp stays as it is. A stamp from before the record moves only when `at_rel_ms` agrees. A row with a step absent keeps its old place.

**Limit:** when a device step cancels an earlier host step, the seam of the host step is still in the wrong place.
