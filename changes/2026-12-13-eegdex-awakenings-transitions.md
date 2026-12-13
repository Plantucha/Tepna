---
bump: minor
type: added
brief: none
---
EEGDex publishes the count of awakenings and the stage transition counts (MET-9a). The architecture carries `awakenings` beside `wasoMin`. The analysis and the node-export carry `stageTransitions`, which holds `counts`, `pairs` and `reason`.

One awakening is one maximal run of wake epochs strictly between the first and the last sleep epoch, over the same bounds that WASO sums. An unscored epoch breaks a run, as it breaks the run that `stageShifts` counts. A night that never slept reads null with `no-sleep-onset`.

The transition table counts each step between two adjacent scored epochs, self-steps included. A pair that touches an unscored epoch is in no cell. Two scored epochs that never touch give null with `no-adjacent-scored-pair`, never a table of zeros.

The manifest grades both ids `heuristic`, because nothing has measured them against a scored reference. The surface prints the awakening count as a new architecture row. The benchmark pilot asked for both (board #15054, item 9).
