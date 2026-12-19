---
bump: patch
type: added
brief: LAPAT-OXYDEX-PORT-2026-12-18-BRIEF.md
---

OxyDex publishes the input term of the Lapat A2a apnoea estimate. `ahiEst.odi3uRate` counts all 3 % events per measured hour, with no artifact gate. The exported `odi3` stays the gated count.

`ahiEst.ahiLapatA2a` holds the estimate. It reads null with the reason `coefficients-absent`, because the two fitted coefficients are not in OxyDex yet. `ahiODI4` and `ahiKulkas` do not change.
