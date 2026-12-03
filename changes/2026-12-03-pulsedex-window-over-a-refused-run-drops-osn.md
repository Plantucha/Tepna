---
bump: patch
type: fixed
---

PulseDex drops a 5-minute window that holds a beat of a refused flag run. A run of 11 flagged beats
fills the median pool of the artifact cleaner, so the cleaner replaces each beat of the run with the
level of the run. The record already refused its HRV family for that reason. The windows over the
run still published `rmssd`, `sdnn` and `pnn` from those replaced beats.

The cleaner now lists each
run of 11 beats or more with its first beat, its last beat and its length. A window that holds one
beat of a listed run publishes no metrics, also when the run crosses the window edge. The result and
the export list each dropped window on `ectopicRunWindows` with the reason `ectopic-run`, its beat
count and the length of the longest run it holds. A window that holds a seam and a run reads
`clock-seam`. A run shorter than 11 beats keeps its window, and a record with no dropped window
carries no key.
