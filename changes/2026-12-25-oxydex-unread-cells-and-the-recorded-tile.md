---
bump: patch
type: fixed
nodes: [OxyDex]
---

OxyDex shows less absence as a value.

- The 30-min motion heatmap draws a window with no motion reading as a hollow cell. Before, it had the colour of a still window.
- The Restless Windows card counts out of the windows with a motion reading. It names the unread windows beside the count.
- The Readiness tile that showed the recording span had the label "Sleep", and the sleep bands graded it. It now has the label "Recorded" and no grade. It rounds the minutes before the split, so it cannot show "7h60m".
- The Sample rate row of the full table prints an em dash when the stamps gave no step. Before, it printed the assumed 1 Hz as a number beside a measured badge. A sample rate now has no good direction.
