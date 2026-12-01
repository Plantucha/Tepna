---
bump: patch
type: changed
brief: none
---

One mutation-kill test group for the `hrvdex-render.js`, `integrator-render.js`, `pulsedex-render.js` and `motiondex-render.js` survivors that Shrike's 2026-12-01 reports left, which need a DOM. The group runs each file in its own `vm` realm over a recording DOM stub and reads what the builders write. Tests only: `tests/dex-tests.js`, no source change.
