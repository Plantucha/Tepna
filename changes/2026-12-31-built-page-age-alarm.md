---
bump: patch
type: added
date: 2026-12-31
---

`tools/built-page-age.mjs` finds the built pages that stay older than their source. It reads the age of the oldest merged source change that a page does not hold. Over 6 hours it posts one note on the board, and one more note when the case ends.
