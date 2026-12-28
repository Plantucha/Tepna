---
bump: patch
type: fixed
nodes: [ECGDex]
---

ECGDex: the other medians of an even count of values are now the mean of the two middle values.

They took the upper one. The change reaches the test for a long-short pair, the alignment with the
device intervals, the smoothed heart rate at the edge of a gap, the motion index, the rate, unit and host jitter of the
motion sensor, and the mark of an unstable QTc window.

The trust of each beat keeps the upper value. PpgDex holds the same function, so both apps change together later.
