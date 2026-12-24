---
bump: patch
type: fixed
brief: none
---
**HRVDex settles the unit of MxDMn from Mean RR when a row has no Mode.** MxDMn is the largest RR interval minus the smallest. Before, an MxDMn of 1.2 s with no Mode read as 1.2 ms. The MxDMn/MeanRR ratio then came out 1000 times too low, with no flag.

- With Mean RR in seconds, an MxDMn from 0.5 to below 3 is in seconds.
- With Mean RR in milliseconds, or outside the plausible RR range, the unit is not certain. The row then has no ratio, and the reason is on the row.
- A Mode outside the plausible RR range also settles nothing, so the row has no Stress Index.
- One alert now counts each refused row of the loaded log, not the newest row only.
- The Welltory warning on converted values counts a row only when that row has a Stress Index.
