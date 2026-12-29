---
bump: patch
type: fixed
apps: [ECGDex]
brief: none
---

The QTc trend and the T-wave alternans in ECGDex now carry the time of the recording in the export too. Before, each stamp counted only the minutes that hold a signal, so a window after a dropout had a time that was too early. GlucoDex pairs each QTc window with the glucose of its time, so its pairs after a dropout are now correct. The QTc and alternans values did not change. The page gives the largest alternans window as a time of day.
