---
bump: patch
type: fixed
nodes: [MotionDex]
brief: none
---

A clock seam from before the record no longer refuses the immobile fraction of MotionDex.

- **Before:** a seam stamp from 3 h before the first row landed on row 0, and `immobileFrac` was null with the reason `clock-seam`.
- **Now:** such a stamp is unplaced. The seam state counts it as `unplacedBeforeStart`, the name that PpgDex uses.
- **A stamp equal to the first row:** it is placed and refuses nothing, because no row is before it.
- **A seam inside the record** refuses the fraction as before.
