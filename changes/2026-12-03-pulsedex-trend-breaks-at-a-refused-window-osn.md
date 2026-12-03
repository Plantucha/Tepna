---
bump: patch
type: fixed
---

The PulseDex night trend breaks its line at a refused window. The window pass refuses a window over
a clock seam, over a refused flag run, or under the 20-beat gate. The chart read the published
windows only, so it joined the two neighbours of a refused window, and its caption counted the
published windows as the whole night.

The chart now keeps each refused window on the time axis as a point with no value. The line stops
before it and starts again after it, and a lone window between two refusals is one dot. The caption
states the count against the night and names each reason, for example "34 of 36 × 5-min windows ·
2 refused (1 clock-seam, 1 ectopic-run)". A night with no refused window keeps its caption. The
app road now lists its seam windows on the result as `clockSeamWindows`, as the export road does.
