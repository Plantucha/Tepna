---
bump: patch
type: fixed
brief: none
---
A shared OxyDex export keeps the reason beside each absent value of a night. Before, the scrub kept the empty value and dropped its reason, and a CPAPDex series lost how each night ended.

The scrub now keeps `absentReasons`, `sleepWakeReason` and the `ending` of a night. Each one has a guard: only the known metric names and the fixed words of the node pass. A new test runs each builder of a series with two records, and it fails when an element loses a key that no list names.
