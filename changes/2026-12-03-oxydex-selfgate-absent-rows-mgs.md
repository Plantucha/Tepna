---
bump: patch
type: fixed
---

The OxyDex self-gate no longer drops a real desaturation because of an absent SpO2 row (Tern A1, A2).

`97 - null` read as a 97 %/s fall, so one absent row on the leading edge dropped the event as `nonphysiologic-kinetics`. A pair with an absent side now has no fall.

The pulse window counted an absent row as dead pulse, so a 60 s gap dropped the event as `perfusion-collapse`. The window now counts only rows with a present SpO2. `pulseWindowSpo2Absent` gives the absent count. A window with no measured row has a null pulse share and no perfusion verdict.
