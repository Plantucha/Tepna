---
bump: patch
type: changed
brief: none
---

Five mutation-kill test groups for `cpapdex-app.js`, `data-unifier-app.js`, `eegdex-app.js`, `integrator-app.js` and `motiondex-app.js`, from Shrike's 2026-12-01 app reports. Tests only: `tests/dex-tests.js`, no source change. Each group slices the named functions out of the app source and runs them with stubbed globals. 28 of 31 hand-planted mutants go red. Three stay green and are equivalent: `cpapdex-app.js` A3 and A7, and `eegdex-app.js` A7. Five have no reachable input and are not pinned: `data-unifier-app.js` A1 A4 A5 and `eegdex-app.js` A1 A5.
