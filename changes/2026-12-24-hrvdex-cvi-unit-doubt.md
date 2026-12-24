---
bump: patch
type: fixed
brief: none
---

HRVDex gives no Toichi CVI for a row whose rMSSD and SDNN are both under 0.5 beside a mean RR in milliseconds. Such a row can be in either unit, and the CVI read 6 too high when it was in milliseconds. The CSI is a ratio, so it stays. An alert line gives the reason.
