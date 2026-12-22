<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
---
`pat-gate.js` returns the verdict AXIS REFUSED, with its reason, when the clock check refused a time axis and its rows run on the device crystal. The gate did not read the refusal before, so such a leg could pass. When no beat-rate ratio exists, the gate names the leg whose beat rate it could not measure. It printed "null % apart" before.
