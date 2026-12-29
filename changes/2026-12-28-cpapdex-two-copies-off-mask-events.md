---
bump: patch
type: fixed
apps: [CPAPDex]
brief: none
---

Count an event off the mask one time when two copies of a CPAP recording hold it. Before this change the night added the counts of the two copies. An event past the end of a short copy also counted as off the mask, although the AHI held it from the long copy. The count now holds only the events that no index holds. An event that the short copy alone holds stays in the count.
