---
bump: patch
type: fixed
apps: [ECGDex]
brief: none
---

ECGDex now warns about a PR interval above 200 ms in both of its tables. Before, one table showed the range 120 to 200 ms and gave the warning only above 220 ms. The PR value did not change.
