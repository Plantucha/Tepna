---
bump: patch
type: fixed
brief: none
---

The ECGDex 10-min amplitude-drop window now refuses a window that holds one absent sample, as the
effort windows do. It used to publish `drops@10m` and `drop.frac@10m` for a window that was only
half real, and it counted each absent sample as not low. The share a refused window held rides out
on `coverage.absentFrac[600]` (Shrike 2026-12-05 F1).
