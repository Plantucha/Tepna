---
bump: patch
type: fixed
apps: [ECGDex]
brief: none
---

The surge search (CVHR) of ECGDex walks the beats that the confidence filter kept, but its gap mask had one entry for each detected beat. One removed beat moved each later gap to the wrong place, so the search could count a surge beside a dropout. The search now leaves out each stretch of more than 10 s with no kept beat, with the seconds beside it that read that stretch. A long run of removed beats is such a stretch too, and its seconds leave the hours of the index. The result names each stretch that the search left out, and the cause. The CVHR index and its hours can change on a recording with a dropout or with long noise.

ECGDex cuts the start of each long recording, because the electrode needs time to settle. The search reads that cut as a stretch with no beat, so 37 s beside it leave the hours too. The hours of each long recording are then about 0.01 h lower. The result names that stretch `settling-edge` and no dropout.

A night with a noise burst every few minutes can lose its CVHR index. The search then leaves out more than half of the night, and the result gives that reason.
