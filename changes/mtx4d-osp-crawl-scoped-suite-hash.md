---
bump: patch
type: fixed
brief: none
---

`tools/mutation-crawl.mjs` keys the suite half of a sweep's identity on the test groups that judge the file, and on the code those groups share. It hashed all of `tests/dex-tests.js`, so each suite edit made each file sweep cold, and the nightly budget ran out after the first targets. The hash covers the whole suite when the suite does not split, when its listing disagrees with the text, or when no group names the file. Each file sweeps cold one time after this change.
