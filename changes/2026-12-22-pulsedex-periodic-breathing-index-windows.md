---
bump: patch
type: fixed
brief: none
---

The periodic-breathing index of PulseDex is the median of 5-minute windows, so one breathing cycle gives one value at each record length. Before, a full night with a very regular cycle read too low and showed no banner. The banner needs the cycle in half of the windows.
