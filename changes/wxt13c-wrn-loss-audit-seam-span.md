---
bump: patch
type: fixed
brief: none
---

The loss audit now adds the witnessed seams between fragments inside the worn window to the worn span. The worn loss already counted those seams, so a short worn span with a long seam published a lost fraction above 1.

Each device also publishes the seam part as `worn_seam_min`. An unwitnessed seam joins neither the loss nor the span.
