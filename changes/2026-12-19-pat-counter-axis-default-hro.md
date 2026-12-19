---
bump: minor
type: changed
brief: PAT-AXIS-FLIP-BAR-2026-12-11-BRIEF.md
---

Five pulse-delay tools time each R peak on the sample counter of the H10 by default. The old default took one rate for the whole file, and its beats walked by a median of 554 ms inside a night. `--ecg-axis linear` reproduces an older number.
