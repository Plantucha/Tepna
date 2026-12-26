---
bump: patch
type: fixed
brief: none
---

Repairs of the stall sampler and of the radio check in capture-host.

- Each night now has its own limit of stall rows. One night with many stalls used the limit of the
  daemon run, so later nights got no row and read as nights with no stall.
- A stall row that only the journal holds uses none of the limit.
- The closing row goes to the night that lost the rows, within a minute after that night ends. Each row
  names its night. The loss audit adds the closing rows of one night.
- The stack sample reads no source file, and it takes the loop thread first.
- A stack sample that fails counts one stall one time. The row stays and names the failure.
- The watchdog warns one time when three scans in a row heard nothing because another scan held the
  radio. It does not restart the radio for that.
