---
bump: patch
type: fixed
brief: none
---

PpgDex SD2, SD1/SD2 and the ellipse area leave out each interval that spans lost time, as SDNN does. In a synthetic series of 3000 intervals, 10 such intervals of 1.8 s had raised SD2. SD2 is now 57.4 ms, the same as in the series with no gap. The sample-entropy tolerance and the runs that sample entropy and DFA α1 read leave out these intervals too. The Poincaré cloud does not draw their pairs.
