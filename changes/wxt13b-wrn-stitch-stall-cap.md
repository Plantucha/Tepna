---
bump: patch
type: fixed
brief: none
---

The 31-night stitch now publishes its manifest, sidecars, key and verdict by rename. A failed run removes the verdict from the run before.

The stall sampler writes one closing row past its row cap, with the worst episode and the count of the others. The loss audit takes the drop count from that row, and it reports null for a capped file with no closing row.
