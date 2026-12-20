---
bump: patch
type: added
brief: MUTATION-SCOPED-GENERATION-2026-09-28-BRIEF.md
---
Add a mutation check on the changed lines of `capture.py` and `webmon.py`.

The mutation gate does not judge these two files, because their functions are too large for its time budget. A change there merged with no mutation run. A new CI job mutates only the lines that a pull request changes.

The job is advisory. It names each mutant that survives, and it does not block a merge.

Its first run found nine gaps in the tests of `capture.py`. New tests close them.
