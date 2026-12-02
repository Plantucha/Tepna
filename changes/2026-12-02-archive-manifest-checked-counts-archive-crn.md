---
bump: patch
type: fixed
brief: none
---

`tools/archive-manifest.mjs sync-manifests` now counts every settled night it examined as `checked` (Tern batch 21 F2). The nights it writes this run go in a new `result.newlyManifested` field. Before, `checked` counted only the new manifests. In the steady state, with every night already manifested, the run was a PASS over 0, and `--json` ended in a stack trace.

An archive with no settled night is now a NOT_RUN that names why. The `--json` print moved inside the `try`, so an invalid verdict becomes a FAIL verdict. The nightly pull calls the tool without `--json`, so its output line keeps the same format.
