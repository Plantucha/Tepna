---
bump: patch
type: fixed
brief: none
---

The cohort worker now scores a PulseDex night with the rule of the PulseDex page. It held a short copy that did not leave out a refused run of beats and did not refuse a night. A night with 20 alternating beats gave a higher `rMSSD` in a cohort than on the page.

`PulseDex.beatMetrics` holds the rule, and `computeResult` and the worker both call it. A refused night keeps its row, with an empty `rMSSD` and `SDNN` and the reason. The numbers of the PulseDex page do not change.
