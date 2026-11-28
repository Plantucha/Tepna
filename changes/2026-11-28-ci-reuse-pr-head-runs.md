---
bump: patch
type: changed
brief: none
---

A push to main now reuses any green pull_request run of the same workflow on the same tree, not only a merge-queue run. In capture-host-ci, the reused run must also have run pytest on every test leg. A run that its relevance filter skipped no longer counts.
