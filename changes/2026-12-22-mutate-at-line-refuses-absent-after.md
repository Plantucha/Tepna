---
bump: patch
type: fixed
brief: MUTATION-PIPELINE-INTEGRITY-2026-08-24-BRIEF.md
---

The mutation canary refuses a recorded mutant that has no `after` text, instead of replaying it as the identifier `undefined`.
