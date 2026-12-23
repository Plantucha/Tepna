---
bump: minor
type: added
brief: TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md
---

The study tools ask `tools/trio-dir.mjs` for the folder of the trio folds. `TEPNA_TRIO_DIR` can point them at a snapshot on the NAS. Without it, they read `uploads/trio` as before. `tools/r5-hr-reference.mjs` now also states the population of nights that it walked. Three tools ended with exit 0 or a raw error over an absent folder, and they now refuse with exit 2.
