---
bump: patch
type: fixed
brief: none
---

Make the two memory readers of the capture box report four absences that they showed as figures.

- `mem_series`: a line whose peak reset the kernel refused gives `hwm_kb: null` and the reason in `hwm_reason`.
- `mem_series`: `hwm_kb` has the shape `peak-since-last-line`, and the three pymalloc figures have keys.
- `heap_series`: a pair reads the capture flag of its second row only, and each point carries its `row`.
- `heap_series`: a pair whose rows are not neighbours in the file gives no rate, with its own reason.
- `heap_series`: a run that stopped before its first row takes its age from `stopped.at`, named in `file.ageFrom`.
