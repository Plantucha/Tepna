---
bump: patch
type: fixed
---

ECGDex gives the Poincaré axes and the PRSA capacities the gap mask. SD1 and the two capacities are
PAIR statistics: they read adjacency. A gap-filtered array puts the two beats on either side of a
dropout next to each other, so the filter fabricates the adjacency the cut removed, and a 300 ms
splice enters SD1 as a real beat-to-beat step. `poincareGeo` now takes the pair mask and the gap-free
distribution base; `prsaCapacity` drops a five-beat window that holds a dropout member. The plotted
array travels with its mask, so the renderer draws no point that stands on a dropout and the ellipse
keeps describing the cloud the reader sees. The export names how many pairs the dropout cost.
