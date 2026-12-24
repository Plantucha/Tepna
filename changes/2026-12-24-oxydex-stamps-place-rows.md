---
bump: patch
type: fixed
brief: none
---

**OxyDex holds each row up to the next stamp.** Before, the hold read only the median step. A 1 s file with each third row absent read an ODI of 15 /h for 10 /h. A file that went on at 4 s lost half its events.
- A reading now holds over a step of 4 s or less, also in a 1 s file.
- A doubled second before a skipped second adds no row.
- A step above 4 s stays a hole.
- A reading with a step above 4 s on each side leaves the series. `stats.coarseSpanSec` and the flag `COARSE_SPAN_UNREAD` give the span of those steps.
- **The ODI of a file with absent rows moves**, and so do the other counts of rows as seconds. A plain 1 s file does not change: the seven OxyDex fixtures keep each output.
