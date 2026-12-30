---
bump: patch
type: fixed
brief: TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md
date: 2026-12-30
---

A study over a fold folder outside the checkout now records the digests of the bytes that it read. `tools/trio-to-nas.mjs --folder <dir> --manifest-only` writes the fold index from a folder.
