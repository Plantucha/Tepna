---
bump: patch
type: fixed
date: 2027-01-01
---

fix(tools): the age check of the built pages answers before its reader stops it

`tools/built-page-age.mjs` gave itself 150 seconds, and the "Verdict adoption" step gives it 120. When no
commit built a page, the tool used all its time and the step got no answer. Each pull request then failed
there, and so did the one that rebuilds the pages. The limit is now 90 seconds, so the tool answers in time
and names the pages that it did not read.
