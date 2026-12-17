---
bump: patch
type: fixed
brief: none
---

A mutation crawl that measured no target now exits 2, and it counts a file that is already VOID as voided. The judge scan refuses an empty `--only`, and the brief-header gate refuses an empty `--base`. The flag-exit scan names the files it could not read in its `--json` report.
