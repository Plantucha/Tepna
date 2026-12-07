---
bump: patch
type: fixed
brief: none
---

Reuse each completed EDF record's bytes across flushes, so the CPAP writer no longer re-CRCs the whole file per record.
