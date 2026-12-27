---
bump: patch
type: fixed
brief: none
---

The HRV confound page has a term for CPAP in its model. The made-up persons get a higher rMSSD on a night with CPAP, and the model gave that gain to the apnea slope. The age reference now uses only persons with no CPAP night. A run with no night on CPAP, or with each night on CPAP, leaves the term out and says so.
