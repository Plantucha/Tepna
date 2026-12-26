---
bump: patch
type: changed
---

ci(capture-host): the mutation jobs do not run a second time at the undraft

`capture-host-ci.yml` ran its two mutation jobs on a draft pull request. It ran them again on the same head when the walker moved the PR out of draft. Rook measured 264 job-minutes of that repeat in 26 PRs (board #25641 section 5).

A first repair gave a skip to a job that the earlier run had passed. Its tool is no longer in the tree. An undraft now starts no run, so the repeat cannot occur. A merge-queue batch still runs `mutation (diff-scoped)` in full.
