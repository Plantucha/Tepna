---
bump: patch
type: fixed
brief: none
---

`carbCategory` reports `null` for an absent, non-numeric or non-finite gram count. The old form read
`g == null ? 'medium'`, so a meal with no carbohydrate figure took the grade of a measured 30 to 74 g
meal. The arm is unreachable through `parseNutrition` today, because the serving push drops a serving
with no carb cell, so no published grade moves. `GLUDSP._carbCategory` now reaches the function for
the §∅ group.
