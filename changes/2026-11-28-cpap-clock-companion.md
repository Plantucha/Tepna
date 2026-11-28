<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: added
nodes: [capture-host]
brief: none
---

Write a CPAP clock companion file beside each card night's EDFs.
The file `Tepna_CPAPCLOCK.json` holds the AS11's measured device-minus-host offset for that night,
its anchors and span, the fixed device zone (UTC−4) and the host clock state over the reads.
A night with no anchors in its window gets a null offset and a reason.
CPAPDex and the Integrator can now read the measured offset (board #9602, #9603).
