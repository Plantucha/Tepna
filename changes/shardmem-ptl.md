---
bump: patch
type: fixed
brief: none
---

`run-tests --jobs=auto` counts 1.6 GB for each shard, and no longer 1 GB. The kernel stopped two full gates in the test step on 2026-12-24. One had 3 shards under a cap of 5 GB, and one had 5 shards under 7 GB. Those caps now give 2 and 3 shards. The same tests run, in fewer processes.
