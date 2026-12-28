---
bump: minor
type: fixed
brief: none
---

PulseDex gives a reason when it cannot show ln(rMSSD). On a long record with mostly constant windows, the median rMSSD is 0 and has no logarithm. The table row says so, and the export has the new key `hrv.time.lnRMSSDReason`.

The reader of the seam sidecar changes in three ways. A backward step of the host clock now lands on the beat of the step. Before, it landed on an earlier beat with the same clock time.

The new export key `recording.validity.seamsRejectedRows` counts the rows that the reader did not keep. When the reader can place no row, `seamsUnplaced` now counts the cut rows also. A file whose last line states seams, but which holds no seam row, now reads as unknown with the reason `seam-count-disagrees`. Before, it read as 0 seams.
