---
bump: patch
type: fixed
---

**PpgDex keeps its time axis in order when the device clock steps after the host clock was set back.** At a device step the axis took the host time. After a host step of −300 s, that time was 300 s less than the axis already held, so the axis ran back over its own samples, and the seams landed on the wrong samples. On a made-up record of 20 minutes, with a host step at minute 8 and a device step at minute 12, the seams landed at minutes 7 and 8.

The axis now goes on from the row before, by the host gap. The seam reader uses the same rule. The accelerometer axis of PpgDex has the same repair. A seam of a forward host step also lands at its place when a device step follows it.

**Limit:** after a forward host step the axis still goes back to the host at the next device step, and it has a hole there.
