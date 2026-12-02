---
bump: patch
type: fixed
brief: none
---

The walker sends no second cancel to a CI run that it cancelled less than 30 min ago. A cancel older than 30 min is sent again, so a lost cancel cannot hold a runner slot for ever.
