---
bump: patch
type: fixed
brief: WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md
---

The `pin-coverage` selftest writes to a temporary folder, so `npm run check` no longer destroys the checkpoint of a run that stopped.
