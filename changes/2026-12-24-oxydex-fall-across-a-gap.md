---
bump: patch
type: fixed
brief: none
---

**OxyDex reads the fall rate of a desaturation on the stamps, so a gap no longer drops a real event** (Tern #22925, #23017, #23118). Before, the kinetics test paired two array positions. The row before a gap and the row after it read as two seconds apart. A slow fall after a gap of 10 s or more then read as a cliff. The event dropped as `nonphysiologic-kinetics`, and its nadir left `minSpo2`.
- The rate is the fall over the time between the two stamps. A pair more than 4 s apart gives no rate. On a 3–4 s cadence the pair is the row before.
- The rate test reads the rows on the two sides of a gap. It does not read across the gap.
- The gap limit is 60 s (`DESAT_SIDES.PRE_SEC`). The step down across a longer gap is a fall that the sensor did not see.
- A shorter gap has a measured value on each side, so its fall counts as shown.
- A short gap is still a cliff when its step less 1, over its seconds, is above 1.5 %/s.
- The event stays when its depth minus that unseen fall still meets the ODI drop. The fall before a dropout inside a real desaturation counts.
- Otherwise the event stays out with the new reason `fall-across-gap`. The nadir gate still masks it, so the settling ramp of `nx947.mjs` keeps `minSpo2` 93.
- A series with no stamps, or a window with an unread stamp, keeps the old 1 Hz reading.
- **ODI-4, ODI-3, the dip counts and `minSpo2` can move on a night with dropouts.** A run of null rows inside a desaturation is a gap too. A 1 s night with null rows can also change.
- Made-up nights: a gap of 600, 60 or 10 s comes before a glide from 90 to 82. Before, the result was ODI-4 0 and `minSpo2` 95. Now it is ODI-4 1 and `minSpo2` 82.
- Made-up nights: a fall from 95 to 87, then a gap. The gap is 4, 10 or 600 s, or 5 null rows. The low after it is 86. The event stays, as on main: ODI-4 1 and `minSpo2` 86.
