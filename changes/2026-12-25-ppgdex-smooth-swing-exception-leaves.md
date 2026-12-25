---
bump: patch
type: fixed
---

PpgDex no longer keeps the intervals of the smooth-swing exception in `correctRR`. The exception came in with #8733, and only made-up beats tested it. Its first read on real nights failed. On the epochs where it acted, the agreement with the chest ECG was worse. Over a whole night, the agreement did not change.

The old fault returns, and a test now states it. During slow, deep breathing, `correctRR` drops real beats. On made-up beats at 6 breaths per minute with a swing of 300 ms, it keeps 373 of 600 intervals. The PpgDex guide now says that slow, deep breathing can lower rMSSD and SDNN.

The result field `nSmoothKept` is gone. `nCorr` goes up on records where the exception acted, so the foot-or-peak choice, `correctionRate`, `validatePPI` and the export field `nCorrected` can move.
