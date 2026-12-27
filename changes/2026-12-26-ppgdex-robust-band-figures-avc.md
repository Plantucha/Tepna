---
bump: patch
type: fixed
nodes: [PpgDex]
brief: none
---

PpgDex keeps three significant figures below 10 ms² in the band powers of each epoch and in their robust medians. Before, each one had one decimal, so a true 0.034 ms² went out as 0. The robust total stays the sum of the three bands beside it.
