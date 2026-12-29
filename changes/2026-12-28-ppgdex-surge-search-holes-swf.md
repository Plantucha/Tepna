---
bump: patch
type: fixed
apps: [PpgDex]
brief: none
---

The surge search (CVHR) of PpgDex took its gap mask from the beat intervals before the correction. The correction drops an interval that spans a dropout, with its mark, so the search could count a surge beside a dropout. The search now leaves out each stretch of more than 10 s with no kept beat, with the seconds beside it that read that stretch. A gap of 10 s or less is no longer left out, as in ECGDex. The CVHR index can change on a recording with a dropout or with a long run of removed beats.
