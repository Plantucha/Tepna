---
bump: patch
type: fixed
brief: RESIDUE.md
---

The PR lander no longer merges past a skipped or cancelled required check (Shrike 552). It also no longer reports a queued merge as landed. Before, such a check existed by name, so it passed both absence tests and the lander merged. A `gh pr merge` that exited 0 printed "merged" even when GitHub had only queued the merge.

The snapshot now names each check with no run past a skip or a cancel. A required check among them counts as never concluded. With nothing pending the lander stops as stuck, and it names the check. After a merge call, the lander reads the PR state and keeps tending a merge that is still open.

A non-numeric or non-positive `--timeout-min` or `--interval-s` now exits 2. Before, such a value gave a deadline that never expired. A failed ruleset read no longer sticks for the whole run, and the poll line says when the required set is unreadable. The tool gains a `--selftest` with 16 legs.
