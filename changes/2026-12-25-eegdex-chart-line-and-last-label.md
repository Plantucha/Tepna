---
bump: patch
type: fixed
brief: none
---

This change repairs two faults in the charts of the EEGDex page. The dashed line of the slow-wave card now stops at zero, because power is never negative. The note below the chart says so when it occurs. The last time label of each chart over the night is now the end of the last epoch. It was the start of that epoch, 30 s early. No export changes.
