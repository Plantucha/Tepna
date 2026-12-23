---
bump: patch
type: fixed
brief: none
---

The capture-host trusts its own clock rate only while the last reference update is at most one hour old. The clock log of each night has a new last column, `last_sync_utc`, with the time of that update.
