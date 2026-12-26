---
bump: patch
type: fixed
---

**ECGDex puts the seam of a host clock step at the right beat.** A row of the seam sidecar carries the host time after the step. The time axis of ECGDex follows the device counter, so it does not take the step. On a made-up record of 20 minutes, a host step of −300 s at minute 10 put the seam at minute 5. A step of −900 s put it at the start of the record, and a step of +300 s put it at minute 15.

`placeRecordedSeams` now reads the two steps in the row, and takes the host step off the stamp of that row and of each later row. A stamp from before the record moves only when `at_rel_ms` agrees. A row with a step absent keeps its old place.

**Limit:** when two host steps cancel, `DexClock.hostAxis` accepts the file, and the axis itself runs backward. The seam between the two steps is then still in the wrong place.
