---
bump: minor
type: added
apps: [ECGDex]
brief: none
---

Klopytat, the second PVC caller of ECGDex, now checks both directions of the signal when the direction of the main wave is not clear. It keeps an answer only where both directions agree. The rule is that of Klopytat 0.2.0.

The card says that the direction is not clear and that Klopytat can miss PVCs. It also shows how many beats got no answer for this reason, and the export has the same count.

With a clear direction, each beat, score and call stays the same.

The app uses the beat finder of ECGDex, so its beats can differ from those of the released tool.
