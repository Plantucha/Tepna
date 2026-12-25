---
bump: patch
type: added
brief: none
---

`tools/verify-fixtures.mjs` accepts `--jobs=N` or `--jobs=auto` and runs the full suite in that many shards. With no flag, nothing changes.

A suite run in shards now keeps a character that arrives in two parts. Before, such a character in a test name could become a replacement mark.
