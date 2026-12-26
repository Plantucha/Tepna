---
bump: patch
type: fixed
brief: none
---

**The clock recovery tool names a night link that it cannot open.**

The corpus walk skipped an entry when it could not read what the entry is, for example a broken link to a night folder. The corpus was then smaller, and no output said so. The entry now stands in `unreadableDirs` with its name and its reason, and the summary lines count it (KCR-1, Tern #26604).
