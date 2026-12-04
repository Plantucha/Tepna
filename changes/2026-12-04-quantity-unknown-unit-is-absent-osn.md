---
bump: patch
type: fixed
brief: none
---

# A quantity in an unknown unit is absent

- `toMetric` and `toDisplay` returned the number unchanged for a unit name outside their vocabulary. A misspelt mass unit then read as a metric value.
- The two functions now return `null` for a named unit that the vocabulary does not hold. A `Quantity` in such a unit stores no value and gives the reason `unknown-unit`.
- A call with no unit stays a dimensionless number.
