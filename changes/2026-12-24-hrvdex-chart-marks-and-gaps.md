---
bump: minor
type: fixed
brief: none
---

HRVDex charts draw what their cards describe, and they show no value on an absent day.

- The CAMQ chart shows its three bands. A cross, a triangle and a star now mark the scores that stand on fewer indicators. Before, each point was a circle.
- The CAMQ card and the High-Stress card give their counts in text. Before, the counts waited for a pointer, and no pointer worked.
- A filled area stops at a gap. Before, it crossed the days that have no value.
- A chart that holds only a limit line says "no data". Before, it printed a scale.
- Two ticks no longer share one label. An axis with steps of 0.05 prints 3.75 and 3.80, and not 3.8 two times.
- A bar stands on 0. Before, a month with 0 high-stress days and a day with 0 days of debt could show a full bar.
- The CAMQ chart keeps an empty slot for the first and the last days that have no score. Before, it ended at the last score.
- The weekday card gives the highest and the lowest day no status colour. Before, the day with the highest stress was green.
- The smoothing control has the name "Trailing mean (points)" and prints how many points the mean can hold.
- The ANS Load chart has the grade "heuristic", as the registry says.
