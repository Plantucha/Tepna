---
bump: minor
type: added
brief: RADIO-DELAY-FLOOR-2026-11-03-BRIEF.md
---

`DexRadio.radioAxis` now gives a floor band beside its tail band. It says if the shortest radio delay of a stream holds a line.

A line is fit when it spans 30 min or more and scatters by 10 ms or less. The band changes no tail band and mints no timing source.

`tools/pat-floor-offset.mjs` reads the same fit, and `tools/pat-floor-delay.mjs` judges the band on nights from 2026-12-20 on.
