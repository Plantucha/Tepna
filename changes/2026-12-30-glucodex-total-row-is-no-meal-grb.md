---
bump: patch
type: fixed
apps: [GlucoDex]
brief: none
---

GlucoDex: a `Total` row of a food log is the sum of the day, and it is no meal.

- Before, a `Total` row with no time made a meal at 00:00, beside the real dinner.
- A row whose group is a total still feeds the daily totals. It no longer makes a meal marker, at any time.
- A serving with no time makes no meal at 00:00. The status line of the food log counts these servings.
