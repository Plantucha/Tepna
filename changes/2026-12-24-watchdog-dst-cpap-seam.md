---
bump: patch
type: fixed
brief: none
---

Age a sample in real time in the box watchdog, and report a backward step of the CPAP device clock as a break. The daemon now publishes `last_sample_ms`, so a summer-time change restarts no live stream and hides no dead one. A CPAP frame with no stamp moves the owed time by its own samples.
