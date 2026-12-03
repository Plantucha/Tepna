---
bump: patch
type: fixed
brief: none
---
The export scrub no longer passes a string or an array through where it expects a block. A filename string in `provenance.inputs[]` used to survive the scrub. Now such an element becomes `null` and keeps its position, and the scrub drops a child block of the wrong shape. `schema.scrubDropped` names each one. The drop report also names a key called `constructor`, `toString` or `__proto__`, which it used to skip.
