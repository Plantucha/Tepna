---
bump: patch
type: changed
brief: none
---

The study tool `cpap-corpus` refuses an unknown flag before it reads a card. It also refuses an `--out` file that exists, and the new flag `--replace` allows it. The run names its root and the count of day folders. `--selftest` runs the tool on made-up cards and checks the residual AHI of each day.
