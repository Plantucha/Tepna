---
bump: patch
type: fixed
brief: none
---

The ECGDex page prints the T-wave alternans figure with no red, no green and no "normal" or "abnormal". The figure is the largest difference between two averages, so noise can only raise it. On made-up beats with no alternans and 50 µV of noise, 16 of 200 records passed the 47 µV limit. The grade of the figure stays `experimental`. The export keeps its fields.

The note in the export (`tWaveAlternans.note`) no longer says that the figure flags instability. It says that the 47 µV flag has no noise floor. The export fields stay.

GlucoDex shows the same figure from an ECGDex export, and it also loses the red, the green and the word "abnormal". Its export keeps the key `tWaveAlternans.abnormal` with the value null.
