---
bump: minor
type: added
brief: none
---

Each measurement of the HRVDex export has a new key, `scoreReason`. It says why the row holds no HRV score. A score that did not come from the vendor gives `score-source-not-vendor`. A row with a score, or a row whose file held none, gives null.
