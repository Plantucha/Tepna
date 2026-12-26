---
bump: patch
type: fixed
---

`release-land` now stops a release when `main` moved below the stamp. The second run of release 5.0.0 failed after `main` moved, and the tool gave no warning. The tool reads `main` again before the gate, before the commit and at a resume between the commit and the merge. It stops with the reason `main-moved` and the list of files. A file stops the run when the release tree changed it also, or when a build reads it.

A new changeset on `main` does not stop the run. The log prints its name, and it goes into the next release. The new flag `--restamp` removes the stale worktree and its local branch, then starts a new run at `plan`. The flag refuses when the branch has an open PR or the tag exists. It refuses also when the worktree holds a commit or a file that the release did not make.
