---
bump: patch
type: fixed
brief: none
date: 2026-12-31
---
**The guard hooks read a very long command correctly.** A hook that piped the command into `grep -q` could miss a match, and the guard then allowed the command. Each of these places in `.claude/hooks` now gives the text to `grep` directly, and a test refuses the old form.
