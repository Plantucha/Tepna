---
bump: patch
type: fixed
---

**ECGDex: noise no longer makes normal beats into PVCs.**

The last release lowered the shortest plausible QRS lobe from 30 ms to 10 ms. Thus a person with a very narrow QRS gets an averaged beat. The beat types also used that floor. Short lobes of noise then pulled the typical width down, and some normal beats read as wide. Healthy recordings got about five times more false PVCs.

The beat types, the PVC and PAC counts and the AF screen use the 30 ms floor again. The averaged beat keeps the 10 ms floor. So do the QTc trend and the T-wave alternans. The QRS, PR and QT do not change.
