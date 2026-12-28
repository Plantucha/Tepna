---
bump: patch
type: fixed
brief: none
---

CI: the advisory mutation job of a pull request builds the pages before it tests. Some test groups read a built
page, and a pull request carries none. So the job refused `oxydex-dsp.js` on such a pull request and tested none
of its mutants.
