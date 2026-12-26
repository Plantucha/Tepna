---
bump: patch
type: fixed
---

`tools/pr-open.mjs` stops before the push when its branch has an open PR already. It counts the open PRs of one bird over each suffix that the bird owns. It refuses a branch whose suffix the roster does not hold, and it refuses an `--as` name that is not the bird of the suffix. The new flag `--relay` lets one bird push for another, and the note names the two birds.

`tools/pr-preflight.mjs` now gives each failure of `pr-compliance` its own name. A gate that could not look, or that a signal stopped, is an exclusion and the run exits 2. `--pr` refuses the body of a PR that has another branch.

`tools/merge-base.mjs` gives `null` for a flag in the place of the head.
