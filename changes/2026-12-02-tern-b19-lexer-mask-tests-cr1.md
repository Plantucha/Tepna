---
bump: patch
type: changed
brief: none
---

Three test groups pin the mask of `js-lex`, `argv-reads`, `probe-equivalence` and `strip-markup` (Tern batch 19, unit B, rows B1–B12). Tests only: `tests/dex-tests.js` and `tests/run-tests.mjs`, no source change. A hand plant of each mutant turns the matching assertion red. Not covered: `stripNonCode` still overshoots by one character on an unterminated string.
