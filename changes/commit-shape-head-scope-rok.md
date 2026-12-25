---
bump: patch
type: fixed
brief: none
---

**The commit-shape gate scans the history of HEAD, and it reads the other branches as a note only.**

- Before this change, the first detector walked every local branch with `--all`. A bad commit on one local branch made the gate red for each bird.
- With no `--range`, the gate scans HEAD. A flag on HEAD gives exit 1, as before.
- The gate also reads the changeset deletions on other branches. A flag there gives a NOTE with the branch name, and the exit code does not change.
- The verdict counts HEAD only. The other branches go into their own field, `result.otherBranches`.
- A scan of HEAD that finds 0 commits that delete a changeset gives exit 2, because the gate examined nothing.
- New selftest legs build a made-up repository. A bad commit on a side branch gives exit 0 and the note. The same commit on HEAD gives exit 1.
