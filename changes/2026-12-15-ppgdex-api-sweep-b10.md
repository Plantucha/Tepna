---
bump: patch
type: fixed
brief: RESIDUE.md
---
PPGDex keeps three axis and span reads on the device clock (API sweep B10).
A row with no readable counter now sits between its counted neighbours, and `relSecFilledRows` counts it.
A sidecar-merged span set keeps the recompute's rails, and each file span names the rail it holds.
The perfusion window maps its epoch bounds through the device axis when that axis is monotonic.
