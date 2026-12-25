---
bump: patch
type: fixed
brief: none
---

When a root step of the CPAP link or of the daemon control passes its time limit, `sudo` now gets a stop
signal first. The kill comes one second later. Before, only the kill came, and `sudo` cannot pass that on.
The caller then reported a time limit while the root command went on. The deploy step keeps the earlier way.
