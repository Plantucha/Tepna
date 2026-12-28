---
bump: patch
type: fixed
brief: none
---

**The night card gives no coverage figure for a device that has no id.** No file name can carry such a device, so nobody looked for its files. The card showed `0.0% captured`, which is a measurement that no one made. It now shows `no device id, so no file can be matched`, and the reason in the data is `no-device-id`. A device with an id and no file keeps its true zero.

**Two link samples of one millisecond no longer stop the timeline.** If only one of the two had a signal strength, the sort compared a number with an absent value and raised an error. The sort now reads the time only.

**The check of a RUNS sidecar reads each episode with its own channel count.** Before, a file with 3 channels and then 1 channel gave a false alarm. The check also passed a sidecar that no sample ever reached, for a stream that has rows. That case is now a fault.
