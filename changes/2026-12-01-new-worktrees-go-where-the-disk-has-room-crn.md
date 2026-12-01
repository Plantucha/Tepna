---
bump: patch
type: added
---

`tools/wt-new.mjs` opens a worktree on a volume with room. Until now every unit ran
`git worktree add ../wt-<task>`, and `..` of the primary checkout is the root filesystem. On the rig
on 2026-12-01, 31 worktrees sat there at 780 to 900 MB each (21.4 GB in total), the root filesystem
held 100 MB free at 08:51Z, and a checkout failed with "No space left on device" (board #10637).

The tool tries `$TEPNA_WT_ROOT` (the only candidate when set), then `/srv/fast/wt`, then the parent
of the primary checkout. It takes the first one that is writable and keeps 4 GiB free after the
checkout, and it refuses with exit 2 when none does. It also refuses a branch name that exists
locally or on origin, links `node_modules`, and prints the new path. `--roots` shows each candidate
and its free space; `--root` prints only the choice.

A sparse checkout is not the fix: `tests/dex-tests.js` requires the committed `uploads/trio`
(632 MB of each tree) to resolve.

`tools/unit-launch.sh` now puts a relative handoff `worktree` under that root, and
`tools/unit-start.mjs` finds the tree there by name through `git worktree list`.
`tools/check-stranded.mjs` prints the new command.
