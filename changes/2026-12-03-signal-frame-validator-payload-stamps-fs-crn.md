---
bump: patch
type: fixed
---

`validateFrame` now inspects the payload members, the stamp axis and `fs` (SF-1, Tern batch 95).

- **F1.** A numeric payload holds finite numbers or null. A row payload holds plain objects. The gate names the first bad member by index. Before, the gate read only the length, so a NaN, a blank or an undefined reached the compute. `toSignalFrame` now takes only an array or a typed array for the intervals. A string `vals` no longer splits into one-character intervals.
- **F2.** Both kinds refuse a `tsMs` whose length differs from the payload. Both kinds refuse a `t0Ms` that is not the first finite stamp. A samples frame still refuses a backward step. An RR frame counts a backward step in a new `warnings` list and passes. `describeFrame` prints the count on the line the Data Unifier and OverDex show.
- **F3.** `toSignalFrame` stores `fs` only when it is a number. `validateFrame` refuses a declared `fs` that is not a finite number above 0.
