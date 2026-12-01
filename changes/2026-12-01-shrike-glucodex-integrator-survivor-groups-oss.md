---
bump: patch
type: changed
brief: none
---

Two mutation-kill test groups for `glucodex-dsp.js` (16 survivors) and `integrator-dsp.js` (10 survivors), from Shrike's Item 10 patches. Tests only: `tests/dex-tests.js`, no source change. The 2 duration assertions that pinned an already-killed mutant (G45) are not kept.
