---
bump: patch
type: changed
brief: none
---

The merge queue config no longer sets `merge_queue.mode`, because Mergify retired that key. The queue stays serial, which is the default without the key.
