---
bump: patch
type: fixed
brief: none
---

EEGDex no longer lets an epoch that the page refuses set the scale of the good epochs. The stager reads the samples of each refused epoch (a hole, a flat or held run, a clock seam, a line tone) as absent. Stages can move on a night that holds refused epochs. A night with none keeps its result byte for byte. Nobody knows how the fit of the model treated such epochs, and no constant of the fit changed. The published agreement figures of the net come from the old input.
