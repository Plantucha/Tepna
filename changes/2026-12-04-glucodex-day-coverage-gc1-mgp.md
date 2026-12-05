---
bump: minor
type: added
brief: none
---

Each GlucoDex day row now carries the share of its day the readings cover, over the population that share came from. ADRR names the days it averaged, of the days the record holds.

`coveredFrac` leaves the day row. It and `coveragePct` named one figure over one denominator, and the
earlier unit landed first, so this unit removes the duplicate and keeps the field that publishes its
denominator (`coverageOf`) and its reason. Three assertions of the merged group read `coveragePct` now.
