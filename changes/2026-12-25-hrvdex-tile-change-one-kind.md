---
bump: patch
type: fixed
---

**The SDNN and rMSSD tiles compare two recordings of one kind only.** The change `vs prev` could compare a whole recording with a median of short windows, or a night with a spot reading. The change then came from the method.

The tile now shows no change in that case, and says that the previous recording is of a different kind. It does not go back to an older recording. The other tiles do not change.
