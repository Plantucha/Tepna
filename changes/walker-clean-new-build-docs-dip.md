---
bump: patch
type: fixed
brief: none
---

The clean step of the PR walker no longer stops on a new file that the docs build makes.

- Git shows a folder with no tracked file as one name. No builder names a folder, so the step refused the new `docs/uploads/` folder.
- The step now reads the name of each file. It removes an untracked file under `docs/` only when the docs build names that exact path.
- Each other untracked file still stops the step, and the refusal gives its name. The step then removes nothing.
- The commit step after a rebase reads the names in the same way.
