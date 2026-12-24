---
bump: patch
type: fixed
---
`run-tests --jobs=auto` reads the memory cap of its own unit, and not only the free memory of the box. A gate under `MemoryMax=8G` on a box with 20 GB free got 8 shards, and the kernel killed it at the cap. The count now takes the smaller of the two figures. A cap on a parent slice also counts. With no cap, the count does not change.
