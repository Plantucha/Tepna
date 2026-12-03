---
bump: patch
type: fixed
---

HRVDex pairs the Stress lag-1 autocorrelation by calendar day, and each trend publishes its count (HT-1, Tern batch 119 L1 to L3).

The 14-day Stress autocorrelation paired list neighbours. The day window keeps no placeholder for a day with no row. A table with a gap thus published a lag-2 value under the lag-1 name. A pair now needs two rows whose days are exactly one apart, and `d_stress_ac_n` publishes the pair count.

The 7-day VO2 mean was the one day-window caller with no test for a measured value. The window keeps one row a day, so a blank later session hid the measured VO2 of that day. The window now keeps the row that carries a VO2, and `d_vo2_roll7_n` publishes the count behind the mean.

`d_sdnn_z` and `d_pnn50_slope` published with no count beside them. `d_sdnn7_n` and `d_pnn50_7_n` now carry it, in the shape of `d_rmssd7_n`. Each count is null when its window holds no reading.
