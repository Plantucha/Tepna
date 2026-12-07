---
bump: patch
type: fixed
brief: none
---

`tools/xmt-ground-truth.mjs` holds the expected verdicts of the known-answer mutation fixture as
data, not prose: eight expectations over two levels. `extreme-mutate.mjs` and `stmt-delete.mjs` import
the table, compare their own answers on `xmt-fixture.js` to it, and exit 4 on a disagreement. The
comparison reads the whole set, so a tool that answers one verdict for every subject fails it.
