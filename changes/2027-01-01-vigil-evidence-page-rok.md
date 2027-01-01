---
bump: patch
type: added
brief: none
---

**The workbench of the capture box has an Evidence page, at `/workbench-evidence`.** It counts the metrics of each
evidence grade and finds each metric by its name, its analyzer or its grade. It also shows the clock of each sensor,
the clock of the box, and what happens beside late packets.

The page takes each grade from the registries of the analyzers when it opens, so it holds no count of its own. A
field that the registries do not hold says “not recorded in the registry”. No grade, calculation, threshold, signal
file or present route changes.
