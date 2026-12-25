---
bump: patch
type: fixed
brief: none
---

The write counters in the status of a sensor now cover all its files. The four counters are the failed flushes, the lost rows, the failed disk barriers and the slowest barrier. Before, a Polar row showed the first two and the slowest barrier for the file of the last packet only. An error on the gyro file went away with the next ECG packet.

The O2Ring and the Muse headband published none of the four, so a full disk did not show there. Now both do. A Muse that a separate tool records has no counter in this daemon, and each value stays null.
