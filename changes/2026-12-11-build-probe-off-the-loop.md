---
bump: patch
type: fixed
brief: none
---

Probe the build id once in a worker thread, so the two `git` children never hold the capture loop.
