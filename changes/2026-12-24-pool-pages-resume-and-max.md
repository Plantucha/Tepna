---
bump: patch
type: fixed
---

The two cohort pages `hrv-confound-analysis` and `cgm-hrv-coupling-analysis` end each run in one place. A run can stop at a failed worker boot, at an error in a lane or at an error in a figure. Each stop now ends the heartbeat, gives the lock back and frees the run button. The status line names the error. Before, such a stop left the button disabled, and the lock got a new time stamp every 2 s.

The CGM page resumes a checkpoint only for the same patients. The checkpoint holds the hypo box and the seed list, and the resume test compares both. Before, the test compared the count alone. Thus a reload with the box set measured part of one seed list and part of the other. A checkpoint from before this change is not resumed; the run starts again.

The figure axes find their maximum with a loop. A cohort of about 130,000 nights gave `RangeError` in `Math.max.apply`, and the two pages permit 100,000 patients.

On the CGM page, a night with no CGM-CV leaves the within-patient arm, the residual figure and the CV contrast of the hypo nights. It was read as a CV of 0. The result object counts those nights in `coupling.withinNightsExcluded` and `hypo.cvNightsExcluded`, and `hypo.pairedPatientsCV` gives the patients of the CV contrast. The page counts an absent entry in the night list of the worker under `entry-absent`.

A run with too few nights for an analysis removes the result of the run before it from the page and from the page global. On the HRV page, the interaction tile has no colour when its test did not run; it was green.
