---
bump: patch
type: fixed
brief: none
---

`run-tests --jobs=auto` now sizes the shard count by free memory as well as by CPU count. It keeps 4 GB free for the other sessions and allows about 1 GB per shard, with a floor of 2 shards.
