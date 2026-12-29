---
bump: patch
type: fixed
---

**MotionDex keeps its time axis in order when the device clock steps after the host clock was set back.** At a device step the axis took the host time. After a host step of −300 s, that time was 300 s less than the axis already held. So the axis ran back over its own samples, and the seams landed on the wrong samples. A made-up record of 20 minutes had a host step at minute 8 and a device step at minute 12. Its seams landed at minutes 7 and 8.

The axis now goes on from the row before, by the host gap. The seam reader uses the same rule. A file with no backward host step keeps its axis.

**Limit:** after a forward host step the axis still goes back to the host at the next device step, and it has a hole there.
