---
bump: patch
type: added
---

OxyDex publishes how much of T90, CT90 and the nadir falls on a moving sample (Tern B7).

`stats.motionOverlap` holds the count of rows below 90 %, how many of them move, and how many carry no motion reading. The share divides by the rows that carry a motion value. It also says if the nadir row moves.

No metric drops a moving sample. A moving body can still desaturate, and an exclusion would turn a measurement into absence. A night with no motion column, or a stuck one, publishes null and names the reason.
