---
bump: patch
type: changed
brief: EDGE-SETTLE-FLOOR-2026-10-18-BRIEF.md
---

ECGDex, PpgDex and OxyDex no longer score the minutes in which a sensor settles. Each node leaves out a fixed time at the start and at the end of a recording. The floors are 140/210 s for ECG, 270/260 s for wrist PPG and 60/50 s for the O2Ring. The export names the computed span and the floor, and it keeps the recorded span. A recording with less than 300 s between the two floors keeps its whole span, and the export says why. Metrics on a longer recording can move.
