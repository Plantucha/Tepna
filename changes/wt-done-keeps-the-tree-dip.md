---
bump: patch
type: fixed
---
`wt-done` no longer removes the worktree of an open PR when GitHub does not answer, or when the shell stands outside a repository. A failed read of the PR now refuses under each flag.

`--landed` now reads the commits after the merge by themselves. A later commit that changes source and adds no new name keeps its tree.

A program that runs from a tree by its path now counts as a user of that tree.

`wt-done --list` uses the same facts as the run, so it no longer names a tree that the run refuses. A locked tree, or a refusal by git, no longer stops the run before the next tree.
