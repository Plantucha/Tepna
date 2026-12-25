---
bump: patch
type: changed
---

ci(capture-host): the undraft run skips a mutation job only when the earlier run of the same head passed it

`capture-host-ci.yml` ran its two mutation jobs on a draft pull request. It ran them again on the
same head when the walker moved the PR out of draft. Rook measured 264 job-minutes of that repeat
in 26 PRs (board #25641 section 5).

The new tool `tools/ci-draft-mutation.mjs` decides on a `ready_for_review` event only. It reads the
newest earlier run of this workflow on the head commit. A job gets a skip only when that run ended
with `success` and that job ended with `success` in it.

Each other state gives the full job: no earlier run, a red run, a cancelled run, and a run that
did not end. A job that the earlier run skipped also runs in full. An error in the tool gives the
full job for both.

The skip stays safe at the merge. A merge-queue batch does not start on `ready_for_review`, so
`mutation (diff-scoped)` runs in full there. A PR that merges with no batch already holds main in
its head: 102 of 787 merged PRs (board #25652). Thus the earlier run of that head tested the same
tree.

The tool does not compare the base branch. If a PR changes its base between the two runs, the
earlier run read another difference, and the tool still gives a skip.
