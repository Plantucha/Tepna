---
bump: patch
type: fixed
---

**MotionDex puts the seam of a host clock step at the right sample.** A row of the seam sidecar carries the host time after the step, but the time axis follows the device counter. On a made-up record of 20 minutes, a host step of −300 s at minute 10 put the seam at minute 5. A step of −900 s gave no seam at all, and a step of +300 s put it at minute 15.

`placeRecordedAccSeams` now takes the host step off the stamp of that row and of each later row, up to the next device step. A stamp from before the record moves only when `at_rel_ms` agrees. A row with a step absent keeps its old place.

**Limit:** when two host steps cancel, or a device step cancels an earlier host step, the seam is still in the wrong place. A host step of less than 60 s has no seam row. A later seam can then be up to 60 s from its place.
