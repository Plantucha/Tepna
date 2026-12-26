---
bump: patch
type: fixed
---

**The `stale-file` check no longer fails a branch that holds the text of main.** A Mergify batch keeps its base after the PRs before it merge. The check then named a guarded file as stale, although the batch held the same content as main. On 2026-12-26, 6 of the 49 newest queue batches failed for this reason, and each one cost a PR its place in the queue.

A guarded file now leaves the comparison when its object at the head is its object on the base branch. The run prints each such file. A file with different content still fails. A file that one side deleted still fails, and a git that cannot read the object still fails. No branch name and no title is exempt.
