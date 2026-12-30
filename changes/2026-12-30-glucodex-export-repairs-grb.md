---
bump: patch
type: fixed
apps: [GlucoDex]
brief: none
---

GlucoDex: the files and tables name what changed the trace, and they give real counts and dates.

- The cleaned CSV and the summary CSV name each correction that is on. These are "Level sessions", "De-drift" and "Shift to lab A1c", which gives the shift. The cleaned CSV gives it in mg/dL, and the summary CSV gives it in the display unit. The cleaned CSV gets a fourth column, `corrections`. With no correction on, both files keep their old form.
- The JSON export has the new field `nWindowsRegressed`. It is the count of windows behind a slope that the app computed. The field `nEpochsRegressed` keeps its name and its value.
- The row "Excursions" gives the count of rises at a meal marker. Before, it always said "unannotated".
- A food log of servings says "no daily total". Before, it said "0-day".
- In mmol/L display, the table and the summary CSV give the glucose limits in mmol/L. The notes of GMI, eA1c and J-index, and the card of the J-index, say that the formula reads mg/dL.
- The review of an export gives the date beside the time of each event. An event with a time alone gets a date only when the record is 24 hours or less. In each other case, the time stands alone.

No threshold and no grade changed.
