---
bump: patch
type: fixed
---

`tools/pat-dip-validate.mjs` and `tools/deep-flow-join.mjs` read the stamp of a CPAP breathing event as its end. `tools/event-stamp-side.mjs` measures from the flow that the stamp is the end.
