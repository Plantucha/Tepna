---
bump: patch
type: fixed
brief: none
date: 2026-12-31
---
**A resumed mutation run sees a change in another module.** `tools/stmt-delete.mjs` and `tools/extreme-mutate.mjs` now put a hash of the root modules and of `tools/` in the identity of a run. Before, a change in a shared module such as `clock.js` kept the old verdicts. An old ledger starts again from zero.
