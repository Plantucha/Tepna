---
bump: patch
type: fixed
brief: none
---

The daily timing table of the capture box now gets its data. The fold script passes the journal on standard
input as `--journal -`, and the flag guard refused that value each time. A tool can now name the flags whose
value can be `-`.

The steps after the fold also end before the time limit of the service. The newest night comes first, and the
next run reads the nights that wait. A failed step no longer leaves an empty file.
