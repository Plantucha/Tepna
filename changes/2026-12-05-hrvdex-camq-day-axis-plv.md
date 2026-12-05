---
bump: patch
type: fixed
brief: none
---

# The HRVDex CAMQ chart leaves a gap on a day with no CAMQ score

The CAMQ chart drew one point per scored session, and the canvas places a point by its index.
So a day with no score closed up, and the line ran through it.
#7091 put the trend charts on a day axis, but the CAMQ chart draws through `drawSimpleLine` and kept the old axis.
Its points now pass through `hrvDayAxis`, so each empty day gets one NaN slot and the stroke breaks there.
The note on an empty slot reads "no CAMQ score on this day".
