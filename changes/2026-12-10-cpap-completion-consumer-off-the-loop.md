---
bump: patch
type: fixed
brief: none
---

Hand the CPAP harvest completion consumer to a thread, so the companion write no longer holds the event loop.
