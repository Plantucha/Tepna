---
bump: patch
type: fixed
---

HRVDex: the Recovery Index now needs four measured rMSSD days in its 7-day window. Before, it counted rows, so four rows with one measured value gave an index of 1.00. A day with two sessions now keeps its latest session that has the value. Before, a blank later session removed the value of that day. The rows carry two new counts: `d_rmssd7_n` for the 7-day rMSSD columns and `d_recovery_debt_n` for the recovery debt. The debt chip shows the count of measured days, and the two Recovery Index alerts show the count of measured days in their baseline.
