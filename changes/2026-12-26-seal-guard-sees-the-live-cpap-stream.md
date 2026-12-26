---
bump: patch
type: fixed
brief: none
---

The recording guard of the three setup scripts sees a live CPAP stream. It asks the two folders that the config names for a file in progress. Before, it answered quiet when only that stream recorded, and the restart cut it.
