---
bump: patch
type: added
brief: BATTERY-VS-SIGNAL-QUALITY-2026-11-29-BRIEF.md
---

Answer whether a device's battery percent changes the data the box collects.
`tools/battery-quality-study.mjs` runs the design the brief froze first: it stratifies
by clock hour and contrasts nights, so the battery never stands in for time of night.
Over 128 nights, 1,260 LINK files and 1,206 OXYFRAME files, no device and no outcome
reaches the frozen rho threshold. The verdict is `analysis/battery_quality_study_2026-11-29.json`.
The reader drops the 155,669 battery values that sit on a disconnected row, because
`capture.py` re-stamps a cache there. The tool declares every outcome it could not run.
