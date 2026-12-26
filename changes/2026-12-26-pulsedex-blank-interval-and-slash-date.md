---
bump: patch
type: fixed
nodes: [PulseDex, OverDex]
---

A comma-separated RR file with a blank interval now counts that row, and keeps the place of the missing beat. Before, the beats on each side became neighbors, and RMSSD was too high.

A file with a date such as 01/10/2026 in its own column now keeps its start time.

OverDex and Data Unifier now give a warning when the intervals of an RR file have no readable time stamp. The warning gives the count and the first line.

A label row can hold a date or a number beside its words, and PulseDex still reads it as the label row. One of its cells can also hold digits only, when another cell names a column that PulseDex knows. Any other row with data in one cell is not the label row, so a blank cell in the first rows no longer loses a beat.
