---
bump: patch
type: fixed
nodes: [PpgDex]
brief: none
---

PpgDex leaves an epoch with no pulse rate out of the shown rate. For a record of 90 minutes or more, that rate is the median of its 5-minute epochs. An epoch with no rate counted as 0. A made-up record of 60 bpm with half of its epochs empty showed 30 bpm. With no epoch rate at all it showed 0 bpm.

The rate now comes only from the epochs that have one, and the tile names their share. With none of them the rate is absent. A record with a rate in each epoch does not change.
