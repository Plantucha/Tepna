---
bump: patch
type: fixed
brief: none
---

The check of battery ageing now keeps its list of read nights for each device. A sensor that you add later
gets its earlier nights too. A new unit under an old name starts a new baseline when its address changes. After
a warning, a new cell in the same sensor opens the warning again, so the next cell can give one also.
