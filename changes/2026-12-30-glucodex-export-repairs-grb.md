---
bump: patch
type: fixed
apps: [GlucoDex]
brief: none
---

GlucoDex: the files and tables name what changed the trace, and they give real counts and dates.

- The cleaned CSV and the summary CSV name each correction that is on. These are "Level sessions", "Remove drift" and "Shift to lab A1c", which gives the shift in mg/dL. The cleaned CSV gets a fourth column, `corrections`. With no correction on, both files keep their old form.
- The JSON export has the new field `nWindowsRegressed`. It is the count of windows behind a slope that the app computed. The field `nEpochsRegressed` keeps its name and its value.
- The row "Excursions" gives the count of rises at a meal marker. Before, it always said "unannotated".
- A food log of servings says "no daily total". Before, it said "0-day".
- In mmol/L display, the table and the summary CSV give the glucose limits in mmol/L.
- The review of an export gives the date beside the time of each event. An event with no date takes it from the start of the recording. With no start, the time stands alone.

No threshold and no grade changed.
