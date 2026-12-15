---
bump: patch
type: fixed
brief: RESIDUE.md
---

The docs-constants gate no longer reports a clean pass over something it did not examine (Shrike 567).

- An unreadable paper is now a failing row, never a skipped file.
- An empty constant list fails, even when a paper claim matches.
- The verdict counts the constants, the paper claims and the papers apart.
