---
bump: patch
type: fixed
brief: none
---

PpgDex refuses the pulse-amplitude waves of a window whose beat times do not increase, or whose median beat step is under 300 ms. Before, such input could stop the page.

A motion cell that is not a number no longer counts as covered. It stays out of the movement threshold in PpgDex and ECGDex, and it refuses a movement beside it. No recording file is known to reach these states.
