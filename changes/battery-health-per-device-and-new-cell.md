---
bump: patch
type: fixed
brief: none
---

The check of battery ageing now keeps its list of read nights for each device. A sensor that you add later
gets its earlier nights too. A new unit under an old name starts a new baseline when its address changes. The
figures of the old unit stay in the state, and they come back when its address comes back. After a warning, a
new cell in the same sensor opens the warning again, so the next cell can give one also.

One limit: the state of an older version holds one list for all devices, and each device that it knows gets that
list. A device that joined late under the older version stays without its earlier nights.
