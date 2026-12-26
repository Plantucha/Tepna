---
bump: patch
type: changed
---

ci: an undraft starts no CI run, and the merge-queue batch is the only full run

A draft pull request defers its heavy legs. The undraft then ran all of CI on the same head, and the merge-queue batch ran it again. The undraft run took 42 of 121 minutes at the median from a green draft to the merge (50 pull requests, 2026-12-26). The four workflows no longer start on `ready_for_review`.

The queue no longer asks the pull request head for `full-run`, because nothing makes that check at the undraft. The batch must still hold a green `full-run` before the merge.

`tools/land-pr.mjs` now waits when the head has no green `full-run`. The branch rules do not name that check, so GitHub shows a deferred head as clean. Without the wait, the tool could merge a head whose suite never ran.

This change also deletes `tools/ci-draft-mutation.mjs` and its step. The tool acted on the undraft event only.
