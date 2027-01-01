---
bump: minor
type: fixed
brief: none
---

The mean heart rate of a whole ECGDex recording leaves out the seconds that noise made unreadable. Before, beats that noise replaced or removed stayed in the mean. In made-up records with up to 20% of such seconds, the mean was then up to about 11 bpm wrong.

- The mean uses the same rule as the 5-minute heart rate. The mean RR interval follows it.
- When seconds are left out, the page shows the share of the recording that the number covers.
- If these seconds are 20% or more of the seconds with beats, there is no mean. The page, the report and the exports name the cause.
- The night report of the Integrator names the same cause in words.
- The exports have two new fields, `wholeRecordHRReadShare` and `wholeRecordHRReason`. They are there only when seconds are left out.
- A recording with no such second keeps its mean.

The beat filter can remove a clean stretch of exercise. The mean then shows the rest of the recording, and it can be 13 bpm too low.
