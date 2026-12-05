---
bump: patch
type: fixed
brief: none
---

Measure a Muse reconnect's silence from the host column when its packet header carries no device time. Refuse the epoch across a backward host step with the reason `clock-seam`.
