---
bump: patch
type: fixed
brief: none
---

Three mutation tools now name the population behind their numbers.

`tools/mutation-adoption-delta.mjs` gives the number of survivors that the second sweep planned. It
refuses two sweeps of different files or of different source, and a batch with no adopted group. One
measurement adds one row to the metrics ledger.

`tools/mutate-triage.mjs` divides by the same count as the sweep. `--apply` refuses when git gives no
answer. `--revert` finds a backup whose source git does not track, and it names a backup with no source.

`tools/mutate-recover.mjs` gives `git worktree prune` a time limit.
