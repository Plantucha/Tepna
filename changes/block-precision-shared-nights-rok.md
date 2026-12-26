---
bump: patch
type: fixed
---

fix(tools): the block precision study compares its arms on the nights that both arms pool

A night with a high drift is at chance in the `raw` arm, and clears chance when the drift is out.
So the arms of `tools/integrator-block-precision.mjs` pooled different nights, and the closing text
compared them. Each de-drift arm now also prints both figures over the shared nights.

- A coarse drift at chance is search noise. The tool does not remove it, and counts such nights.
- The engine refuses the fit of a drift that leaves its search. The tool prints that reason and the reach
  beside the slope, and each pooled cell counts such nights.
- `rayleighP` in `tools/circular-stats.mjs` reads a rounding excess over 1 as a perfect lock.
- A `--dir` folder that cannot be read exits 2 and gives the reason.
