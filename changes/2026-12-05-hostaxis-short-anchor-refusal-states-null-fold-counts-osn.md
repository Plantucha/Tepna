---
bump: patch
type: fixed
nodes: [suite]
brief: none
---

Report `null` for the two fold counts on the `DexClock.hostAxis` refusal that returns before the fold scan.

- That refusal sits above the scan, so the scan counted no repeat and no contradiction there.
- The count of absent rows stays a number on that arm, because the collection loop measured it.
- The three nodes that forward the counts test them with `> 0`, so their exports do not change.
