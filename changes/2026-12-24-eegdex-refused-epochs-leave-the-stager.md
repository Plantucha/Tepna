---
bump: patch
type: fixed
brief: none
---

EEGDex no longer lets a false signal set the scale of the good epochs. The stager reads a flat epoch, an epoch with a held run and an epoch of line tone as absent. In an epoch with a run at the rail, only the samples near the rail are absent. An epoch with a hole or a clock seam reaches the stager as before, and the page still refuses its stage.

Stages can move on a night that holds flat, held-run, rail-run or line-tone epochs. A night with none of them keeps its result byte for byte. Nobody knows how the fit of the model treated such epochs, and no constant of the fit changed. The published agreement figures of the net come from the old input.
