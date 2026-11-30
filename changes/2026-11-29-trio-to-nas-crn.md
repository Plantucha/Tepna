---
bump: patch
type: added
brief: TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md
---

Add `tools/trio-to-nas.mjs`, the copy that the owner runs to move the trio folds to the NAS. The owner chose NAS-only storage on 2026-11-29. The tool copies `uploads/trio` at one commit to `/mnt/nas/tepna-corpus/trio-folds/<commit12>/`, reads every file back, and emits a `tepna.verdict/1` object. A snapshot is write-once, and an unmounted share reads as `NOT_RUN`.

Add `analysis/trio-nas-manifest.json`: the size, blob id and SHA-256 of each of the 923 fold files at `5d44b3b33123`. The manifest stays in the repository.
