---
bump: patch
type: added
brief: none
---

**The workbench of the capture box has a Sessions page, at `/workbench-sessions`.** It shows the last 31 nights, one
night with each device, the verdict of the night with all reasons, the delay of the sensor packets, and a table of
all nights with a search. A button opens an analyzer with the files of the night.

The page takes each state, hour, part and file list from the rules of the Nights view, so the two pages agree. The
Nights view stays as it is. No calculation, threshold, signal file or present route changes.
