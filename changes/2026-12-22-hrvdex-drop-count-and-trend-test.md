---
bump: minor
type: fixed
brief: none
---

HRVDex names the rows that it could not use on the import line, and it says when that count is unknown. The HRV trend in HRVDex and PulseDex now needs a slope that is larger than its own error, so noise alone rarely shows a trend. HRVDex reads a negative SDNN, rMSSD or HRV Score as absent.
