---
bump: patch
type: fixed
brief: FIXTURE-VERIFICATION-GATE-2026-07-14-BRIEF.md
---

`computeHash` now moves on an edit to `pulsedex-app.js` or `ecgdex-app.js`. Each of these files builds a part of the export, and both were on the display-only list, so an edit there read as export-inert. The other apps are on the list by name, and a new app counts as compute code.

GATE B now reads every input of a fixture. A changed input is a failure, also when a different input is absent.
