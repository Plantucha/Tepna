---
bump: patch
type: fixed
---

**The CPAP continuity check reads an interval only when it is a finite real number.** The check took the interval of a device frame through `float()`. An interval of infinity before a drop made a hole of one hour read `verified-continuous` with a gap of 0. NaN or infinity inside a session made a hole of two hours count 0 stalls, and NaN before a drop raised an error. `True` read as an interval of 1 ms.

Text, a bool and each value that is not finite now clear the owed sample, the same as an interval of 0. The resume then stays `resumed-unverified`, and `stalls` stays absent until the check can compare two frames. The same rule applies to the sample count.
