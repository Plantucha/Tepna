---
bump: patch
type: fixed
brief: none
---

The write counters of a device cover all its files. The arrival file, the clock file and the frame log are now in the sum too. A device with no open file has no count, so each of its values is null and not zero. A Muse that a separate tool records has no counter in this daemon.
