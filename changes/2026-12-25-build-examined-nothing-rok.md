---
bump: patch
type: fixed
brief: none
---

`build.mjs --check` now exits 2 when it checked no owned bundle. Before, it printed "clean" and exited 0 over nothing.

The build line now names each fixture that it cannot read in this checkout. Before, the count dropped such a fixture in silence. In a worktree with no `uploads/` the line then gave no order to regenerate, and a reader took that as "nothing owed".
