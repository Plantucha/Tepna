---
bump: patch
type: fixed
brief: none
---

ECGDex no longer has the `HRV Score`. It was a line on the `rMSSD` of one record, with no source. It leaves the page, the table and the export field `personalization.ansReadinessScore`.

The headline is now `rMSSD` in ms with its badge. The colour comes from the age reference, so a page with no entered age shows no colour. An `rMSSD` above 250 ms stays on the page and has no grade. The page gives no training advice. An old export with the field still loads.
