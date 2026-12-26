---
bump: patch
type: fixed
---

fix(withings): the reader counts a block once when a later export holds it with more samples

A later Health Mate export can hold the same block with more samples. The reader removed exact copies
only, so the shared samples counted twice and no warning said so.

The reader now compares the blocks that have one start and one UTC offset. When the shared samples
agree, the longer block stays. When they differ, both blocks stay and a warning says that the minutes
count twice. Each frame carries the two counts in `rowsDropped`. The reader does not compare blocks
that overlap from different starts.
