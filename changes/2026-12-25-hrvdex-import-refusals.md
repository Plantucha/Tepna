---
bump: patch
type: fixed
---

**HRVDex adds no measurement for an export that holds no HRV.** An export with a start and a length but no HRV values became an all-night row with no values and no reason. HRVDex now adds no row and names the cause. An export that gives the reason for its absent values keeps its row and that reason.

**A start stamp must be a real date.** A stamp of 0, an empty stamp or a stamp in seconds gave a row in January 1970. HRVDex now leaves that recording out and counts it.

**A length of 0 or less is an absent length.** The number of epochs then gives the length, if the export has them.
