---
bump: patch
type: fixed
brief: none
---
The cross-night envelope now names the item that its z describes. A headline callout fires only when that item is the newest item, and it counts the baseline as the prior items, not all items. The ECGDex and PulseDex headlines count the prior items too.

The span is null when any item is undated, and a new `undatedCount` says how many are. An item on which no metric measured a value no longer takes full weight. `coverageWeighted` reads false when a node passes no weight function. `validate` now checks the blocks against each other. An engine answer with no count reads `n: null` and an insufficient trend.
