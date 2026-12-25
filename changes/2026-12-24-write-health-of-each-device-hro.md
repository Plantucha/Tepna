---
bump: patch
type: fixed
brief: none
---

The write counters of a device now include the failed disk barriers, beside the failed flushes, the lost rows and the slowest barrier. One helper gives all four for each live runner.

The counters cover all the files of the device: the arrival file, the clock file and the frame log are now in the sum too. A device with no open file has no count, so each of its values is null and not zero. A Muse that a separate tool records has no counter in this daemon.
