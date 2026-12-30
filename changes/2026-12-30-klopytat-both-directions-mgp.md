---
bump: minor
type: added
apps: [ECGDex]
brief: none
---

Klopytat, the second PVC caller of ECGDex, now checks both directions of the signal when the direction of the main wave is not clear. It keeps an answer only where both directions agree. The rule is that of Klopytat 0.2.0.

The card says that the direction is not clear and that Klopytat can miss PVCs. It also shows how many beats got no answer for this reason, and the export has the same count.

With a clear direction, each beat, score and call stays the same.

With the same beat marks, the app and the released tool gave the same answer for each beat of 17 made-up signals. The app uses the current beat finder of ECGDex, and the released tool holds an older one. So some marks differ by up to 0.1 s, and a few answers differ for this reason.
