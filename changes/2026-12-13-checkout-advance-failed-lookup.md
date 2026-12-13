---
bump: patch
type: fixed
brief: RESIDUE.md
---
checkout-advance no longer reads a failed ref lookup as an absent path (Shrike 510). Before, such a path became `not-in-ref`, which blocks nothing and counts as examined, so a PASS could stand over a path that nothing compared. Now the lookup uses `git ls-tree`, and a lookup that fails gives `unreadable`, which blocks. A file where the ref holds a directory is also `unreadable`. A staged rename now counts once, and its source path is no second entry. A differing path with no line count adds no 0 to the total, and the verdict counts such paths beside the total.
