---
bump: patch
type: fixed
brief: none
---
The CPAP link of `capture-host` counts a bad frame one time. Before, it counted the same frame again at
each new part of the next frame, so the published count `fig_crc` was too high. The data of a good frame
does not change.
