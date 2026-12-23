---
bump: patch
type: fixed
brief: none
---

The file name of a multi-night export counts each night. Seven nights now read `7d`, where they read `6d` before. The Integrator refuses a heart rate series with samples more than two minutes apart, and does not run without end.
