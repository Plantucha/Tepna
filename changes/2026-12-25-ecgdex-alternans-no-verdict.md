---
bump: patch
type: fixed
brief: none
---

The ECGDex page prints the T-wave alternans figure with no red, no green and no "normal" or "abnormal". The figure is the largest difference between two averages, so noise can only raise it. On made-up beats with no alternans and 50 µV of noise, 16 of 200 records passed the 47 µV limit. The grade of the figure stays `experimental`.

The note in the export (`tWaveAlternans.note`) no longer says that the figure flags instability. It says that the 47 µV flag has no noise floor. `tWaveAlternans.abnormal` and `tWaveAlternans.thresholdUv` leave the export in the change that reads the figure in windows.

GlucoDex shows the same figure from an ECGDex export, and it also loses the red, the green and the word "abnormal". It prints the noise control of the ECGDex export beside the figure, and it says when an older export has none. The GlucoDex export carries the control as `tWaveAlternans.controlUv`.

The true or false value of `tWaveAlternans.abnormal` leaves the GlucoDex export. The key stays and now holds null, because this node has no noise floor for the 47 µV limit.
