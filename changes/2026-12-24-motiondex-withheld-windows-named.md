---
bump: patch
type: fixed
brief: none
---

**MotionDex names the share rule when the rule withholds the breathing windows.** The rule has no reason token of its own, so the reason reads `no-periodicity` or `slower-period` by the larger count. The count of the withheld windows stopped in the tracker. Now the effort summary, the export and the import carry it as `respRateWithheld`, only when the rule withheld one window or more. The page adds "N windows passed, but too few of the night to tell from noise" beside the reason. When a run keeps the rate and the rule withholds other windows, the card shows the count beside the rate too: "N windows passed, but in no run, so the rate leaves them out".
