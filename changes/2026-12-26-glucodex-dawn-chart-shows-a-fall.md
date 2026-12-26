---
bump: patch
type: fixed
---

**The GlucoDex dawn chart shows a fall.** The per-day dawn chart had a floor fixed at 0. A day on
which glucose fell from the night window to the morning window has a negative difference. That point
drew outside the picture, and when each day fell the two axis labels changed places. The axis now
spans the smallest and the largest of 0 and the values, and a solid line shows 0 when a value is
negative. A chart with no negative value does not change.

The edit is in `glucodex-app.js`. `lineChart` keeps its floor for its other callers.
