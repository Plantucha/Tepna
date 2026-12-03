---
bump: patch
type: fixed
---

PulseDex keeps its 5-minute epoch grid when one beat has no stamp. The window cursor advanced on
`t[i] < w1`, and that test is false for an absent stamp, so one such beat held the cursor for the
rest of the night: every later window came up empty, and the grid dropped it. On an 8-hour night of 28 800
stamps with one absent member at beat 14 400, the node published 44 of its 87 epochs and an epoch
lnRMSSD of -0.357 against 2.067, beside a whole-record figure that never moved. A night whose last
stamp was absent published no epoch at all, because the grid end read that stamp outright.

The beat now stays in the window the cursor is filling and the grid runs to the last finite stamp.
The node counts the absence and publishes it: `untimedBeats` is the holes in the stamp column, and
`untimedWindowBeats` is the beats the grid could not place. Both are `null` for a stream that
carries no stamp column, and 0 for a whole one. One absent stamp places no seam and refuses
nothing, which is the 2026-09-17 ruling: reduced coverage annotates, a discontinuity refuses.
