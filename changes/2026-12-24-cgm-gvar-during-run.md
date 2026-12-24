---
bump: patch
type: fixed
---

The CGM and HRV coupling page does nothing when the glucose list changes during a run.

Before, the change started an analysis of the rows that were ready at that moment.
The cards and `window.CGM_HRV_COUPLING` then showed a part of the run with no mark.
The end of the run reads the list and analyses all rows, as before.
With no run active, a change of the list analyses again, as before.
