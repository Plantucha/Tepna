---
bump: patch
type: fixed
brief: none
---
**HRVDex settles the unit of MxDMn from Mean RR when a row has no usable Mode.** MxDMn is the largest RR interval minus the smallest. From 0.5 to below 3, it can be milliseconds or seconds. Before, an MxDMn of 1.2 s with no Mode read as 1.2 ms. The MxDMn/MeanRR ratio then came out 1000 times too low, with no flag.

- With Mean RR in seconds, such an MxDMn is in seconds.
- With Mean RR in milliseconds, absent, or outside the plausible RR range, the unit is not certain. The row then has no ratio, and the reason is on the row.
- A Mode outside the plausible RR range, such as 0, settles nothing. Mean RR then decides, as in a row with no Mode.
- A unit that Mode or Mean RR settled has its own line in the alerts. Before, that line said that a value was outside its range.
- One alert now counts each refused row of the loaded log, not the newest row only.
- The Welltory warnings count converted values and refused units only in rows where they change the Stress Index.
