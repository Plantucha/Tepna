---
bump: patch
type: fixed
brief: none
---

The breathing rate that ECGDex reads from the ECG amplitude no longer drops to one third or one quarter of the true rate. At 47 beats and 18 breaths a minute, ECGDex could show 6. The breathing rate from the chest acceleration uses the same search, so it takes the same repair.
