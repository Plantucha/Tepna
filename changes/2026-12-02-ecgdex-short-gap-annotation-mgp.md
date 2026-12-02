---
bump: patch
type: added
---

ECGDex: the record names the dead time that sits inside its own active seconds.

`buildNN` splits every inter-beat delta at the 10 s coverage cut. Above it the seconds
lower the coverage. Below it they join `activeSec` and do not, so six lead-offs of 9 s read
100 % coverage over 54 s of dead time. Four lead-offs of 12 s, the same defect one second
the other side of the cut, read 97.3 %.

The row and the export now carry `shortGapSec` and `nShortGaps` beside `activeSec` and
`gapSec`. The cut is 2 s, which is where the repair gate already stops calling an interval
a heart-beat interval.

This annotates, under the ruling of 2026-09-17: a discontinuity refuses, reduced coverage
annotates. A 9 s hole is one continuous stretch of signal with a hole in it. So
`activeSec`, `coveragePct` and `lowCoverage` keep their values and their meanings, and no
tier, denominator or epoch count moves.
