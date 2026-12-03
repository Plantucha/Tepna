---
bump: patch
type: fixed
---

GlucoDex ranks censored `Low` and `High` cells in its percentiles, and the per-day floor counts the days it refuses (GR-3).

The panel nulled `min` under a censored `Low` cell, but `p10` to `p90` ranked only the numeric cells. The AGP bands did the same in each half-hour bin. So the lower band hid the time that the `Low` cells held. A censored cell now ranks below every numeric reading, or above every one for `High`. A percentile whose rank lands on a censored cell reads `null`, and `pctRefused` names it with the reason `censored-rank`.

The summary `glycemic` block carries `pctRefused`, and an AGP bin with censored cells carries `nBelow`, `nAbove` and `pctRefused`. With no censored cell, every percentile is the same as before.

`perDay` dropped a day with fewer than 6 measured readings, and no field counted it. The result now carries `dailyRefused` with the count and each refused day, its measured count and its reason. The node-export publishes it as `crossNightRefused` beside `crossNight`, and the summary export as `perDayRefused`.
