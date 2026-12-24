---
bump: patch
type: fixed
---

**OxyDex shows the Zone 2 window and the MAF heart rate at the Research depth only.** The registry gives both numbers the depth `research` and the grade `heuristic`. The two chips below the readiness score and the two tiles of the cardiac card showed them at the Core depth.

The four places now read their depth from the registry, so a later change of the registry moves them. A reader at the Core or Advanced depth no longer sees them there. No computed value changes.
