---
bump: patch
type: changed
brief: EDGE-SETTLE-FLOOR-2026-10-18-BRIEF.md
---

Fusion now compares each sensor over the same 5-min windows. The windows open when the last sensor has settled, and no window runs past the time at which the first sensor stops being clean. Before this change each sensor counted its windows from its own first sample.

A node that gets a recording alone opens its 5-min grid at the settle floor. This applies to ECGDex, PpgDex and OxyDex. Each epoch in an export now carries its exact start time, and the export names the start of the grid. The Integrator pairs the epochs by that time. Its card names each sensor whose windows do not open together with the others. Epoch values and the three-cornered-hat sigma can move.
