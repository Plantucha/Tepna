---
bump: patch
type: fixed
brief: none
---

The breathing rate that ECGDex reads from the ECG amplitude no longer drops to one third or one quarter of the true rate. At 47 beats and 18 breaths a minute, ECGDex could show 6. The step to one third must show in the series before the band filter and after it, so a slow breath with a strong third harmonic keeps its rate. A slow drift of the amplitude can still defeat that test, and the guide states this limit.

The breathing rate from the chest acceleration uses the same search. It takes only the repeated step to one half, and never the step to one third.
