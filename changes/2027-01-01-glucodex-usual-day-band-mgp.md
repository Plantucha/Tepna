---
nodes: [GlucoDex]
bump: patch
type: fixed
date: 2027-01-01
---

**The bands of a usual day in GlucoDex no longer fall to zero.** A `Low` or `High` value of the sensor can hide an
edge of a band. The page drew that absent edge as 0. Now the band, or the line, breaks there, and the caption names
the word. A page with no band gives the true cause. The time line names the cause where the middle value is absent.

Drawing only. No calculated value and no export changes.
