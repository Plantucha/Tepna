---
bump: patch
type: fixed
brief: RESIDUE.md
---

CPAPDex comparator and trend block keep four absences visible (API sweep item 1104, F065-F068).

- The live-versus-SD comparator now refuses two header rates that differ, because it does not resample.
- A trend over a constant series publishes a null R², not a measured 0.
- The Mann-Kendall S is null below three points, the same as tau and p.
- The direction-disagreement flag is null when tau or the slope is absent.
