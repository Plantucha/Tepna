---
bump: patch
type: added
date: 2026-12-31
---

`tests/run-tests.mjs` has a new option, `--first-folder-only`. With it, the runner looks for its inputs in `DEX_UPLOADS` only, or in `uploads/` of the checkout when that name is not set.

The runner prints how many inputs it looked for and how many were absent. The verdict object holds the same two counts and says that such a run is not the full gate. With no option, the search does not change.
