---
bump: patch
type: changed
date: 2026-12-22
---

The nightly fold of the trio corpus writes to a folder outside git and copies it to the NAS. It makes no commit. `tools/trio-to-nas.mjs --folder` checks each file after the copy.
