---
bump: patch
type: changed
---

The capture-host mutation gate starts `mutmut` once per module and not once per function. `mutmut` lists every test and runs the covering tests clean each time it starts. A change to five functions therefore paid for that clean run five times.

The verdict of each function does not change. If the time budget cuts a run, the gate still reports each function that the run finished. The log gives the test time of each function.
