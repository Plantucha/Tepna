---
bump: patch
type: changed
brief: none
---

**ECGDex lowers the grade of its beat types and its ECG intervals to experimental.** The PVC and PAC counts, ectopy, couplets, runs and bigeminy read `measured` before. Against expert labels, the classifier finds only a small part of the PVCs. So these counts are a hint, and not a tally.

QT, PR, QRS duration and the ST level also read `measured`, and both QTc values read `validated`. No test holds them against expert marks yet. A later test can raise them again.

No number changes. The guide, the HRV card and the QTc row of GlucoDex show the same grade.
