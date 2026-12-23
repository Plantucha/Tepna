---
bump: patch
type: fixed
brief: none
---
A live file that the host cut for the restart-storm hold, or by a cancelled runner, now says so. Before, its `ended` field said `link-lost`. A live poll that failed now reads `error`.
