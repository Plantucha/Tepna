---
bump: patch
type: fixed
---

GlucoDex refuses a glucose of 0 mg/dL and counts it (GL-2, row A5).

A CGM reports a concentration. A 0, and every negative number, is no glucose value. The module asked that question in four spellings. `bgRisk` and `adrr` skipped a value of 0 or less. `grade` skipped its own log-log domain floor. The absence gate skipped a non-finite member alone.

A 0 is finite, so the panel held the one spelling that let it through.

The cost was a panel computed over nothing. A frame of 288 zero cells published mean 0, GMI 3.3 %, eA1c 1.6 % and CV 0 %. It read 100 % of the time below 54 mg/dL. The same frame read null for LBGI and for GRADE, so the file disagreed with itself. Six zero cells among 288 flat readings published a minimum of 0 mg/dL. They raised the CV to 14.6 %, against 0 % for the record without them.

One predicate decides it now. The absence gate drops a non-positive value where it already drops a non-finite one. The count rides its own field, `nNonPositiveIn`, in both exports. A cell of 0 is a cell the file held, so it is not an absence. The panel names its refusal `no-positive-readings`.

No CGM export in this repo carries a 0 cell. So the five GlucoDex fixtures each read 0 for the new field, and no metric moved.
