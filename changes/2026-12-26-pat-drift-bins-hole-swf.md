---
bump: patch
type: fixed
brief: none
---

The PAT drift keeps a 5-minute bin that has a recorded hole in the foot signal. The beats inside the hole no longer count as misses of the bin. A bin now also needs 60 paired beats, so a bin with a few beats cannot give a drift step.
