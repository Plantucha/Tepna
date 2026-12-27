---
bump: patch
type: fixed
---

GlucoDex: a meal near midnight finds its rise, and one ECG night gives no correlation.

- A glucose rise after midnight now matches a meal before midnight. A rise before midnight matches a meal soon after it. The window stays at 20 min before to 75 min after the meal.
- `glucoseAutonomicCorrelation` is `null`. It held one of three constants plus a risk term, and that is not a correlation.
- The new field `glucoseAutonomicCorrelationReason` reads `one-ecg-night`.
- The event `glucose_autonomic_correlation` keeps its name and carries the concordance word.
- The fusion card, the metrics table and the empty card say the same.
