---
bump: patch
type: fixed
brief: none
---

Write the capture status file in a thread, so a slow rename on a busy disk never holds the event loop.
