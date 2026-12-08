---
bump: patch
type: fixed
brief: none
---

The release PR body now names the changesets the fold consumed, not the set a plan read in another
tree. `tools/release-land.mjs` ran its plan in the primary checkout before any fetch, and stamped the
release in a worktree cut from `origin/main`. The stamp step now reads the fold's own record, which is
the changesets `release.mjs` pruned in that worktree. It refuses a stamp that pruned nothing, and it
logs both directions of a disagreement with the plan. The cleanup step also fetches before it
fast-forwards the primary checkout, and it names the exit code when `wt-done` refuses.
