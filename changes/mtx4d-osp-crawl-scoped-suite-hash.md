---
bump: patch
type: fixed
brief: none
---

`tools/mutation-crawl.mjs` now hashes only the test groups that judge the file, and the code that those groups share. It hashed all of `tests/dex-tests.js` before. Each suite edit made each file sweep cold, and the nightly budget ran out after the first targets. The hash covers the whole suite when the suite does not split, or when its group list disagrees with the text. It also does so when no group names the file. Each file sweeps cold one time after this change.
