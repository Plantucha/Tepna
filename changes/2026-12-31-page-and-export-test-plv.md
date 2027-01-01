---
bump: patch
type: added
brief: none
date: 2026-12-31
---
**A new test compares each number of a page with the files that the page saves.** `npm run gates:page-export -- --app hrvdex` runs one of the ten apps on made-up input. A number with no rule makes the test fail, and so does a known difference that is gone.

The workflow `browser-gates` runs the apps that a pull request moves. The job is not a required check. `tests/page-export/README.md` tells how a new number gets its rule. No number of an app changes.
