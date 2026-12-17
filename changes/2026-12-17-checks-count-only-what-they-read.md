---
bump: patch
type: fixed
brief: none
---

Five checks no longer report a pass over a thing that they did not read. A runner reads a child with no status, or an unknown one, as UNKNOWN. The name check excludes a file that it cannot open, and it refuses an empty file list. The timestamp bench compares its table rows with the page totals. The child-death probe does not count a timed-out case as a death. The export check exits 2 when it finds no export, and a truncated export fails.
