---
bump: patch
type: added
brief: none
---

**The workbench of the capture box has a Live Scope page, at `/workbench-scope`.** It shows the signals that arrive
now, the state and the rate of each stream, the averaged beat and pulse, and the oxygen since the page opened. The
page hatches a part with no samples, and it draws no line across that part.

The page takes each state, rate and figure from the rules of the present monitor, so the two agree. A hidden page has
no connection to the box. The present live views stay as they are. No calculation, threshold, signal file or present
route changes.
