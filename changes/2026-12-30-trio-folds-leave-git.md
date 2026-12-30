---
bump: patch
type: changed
brief: TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md
date: 2026-12-30
---

Git tracks no trio fold. `analysis/trio-nas-manifest.json` holds the path, the digests and the stamp of each fold. The judges of the corpus read that index and give the same results. The stamp audit now runs in the nightly copy, where the folds are.
