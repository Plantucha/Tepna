---
bump: minor
type: added
---

`tools/trio-batch.mjs` takes a `--deadline` flag. A run starts another night only while the time left
covers one. The run then ends, writes its record and its verdict, and exits 0.

MEASURED on vigil, over the two 3 h folds of 2026-11-30 and 2026-12-01 (`journalctl -u tepna-fold`,
57 planned nights each):

| the two runs | 2026-11-30 | 2026-12-01 |
|---|---|---|
| nights started, of 57 planned | 37 | 37 |
| per-night minutes, p50 · p90 · max | 4.45 · 5.75 · 7.07 | 4.57 · 5.90 · 7.35 |
| minutes spent on the night the kill interrupted | 3.48 | 2.23 |
| the unit's own result | timeout | timeout |

Each fold met `TimeoutStartSec=10800` with one night still folding. `clearNightOutputs` empties a
night's folder before it recomputes that night. A kill inside that window is therefore the one moment
at which a night holds fewer exports than it held before the run. The 2026-12-01 kill landed in
2026-11-11, whose folder then held 1 of the 6 files a folded night carries, and no stamp. The unit
itself read `failed` with `Result=timeout` on both days, which no reader can tell from a fold that
broke.

The deadline adds three things, and not a fourth:

1. No night is in flight at the end, so no folder stays part-written and unstamped.
2. The run ends rather than dies, so the unit's handoff step runs and the journal carries a verdict.
3. The run does not spend its last minutes on a night it cannot finish.

It folds no extra night. The owner raises the cap, and the dispatch order decides which nights a
capped run folds.

`capture-host/deploy/tepna-fold.sh` derives the deadline from the unit's own `TimeoutStartSec`, less a
120 s tail for the run record. One cap governs both halves. A constant in the wrapper would be a
second cap, free to drift from the unit's own, which is E14 in
`NIGHT-0928-ERRORS-2026-09-29-BRIEF.md`. The wrapper needs no unit change, so the box picks it up on
its next update.

An absent flag means no deadline. The tool refuses a spec it cannot read, and it names that spec.
An unloaded unit, an `infinity` cap, or a cap under the tail all leave the fold exactly as it runs
today.

Nineteen `--selftest` assertions pin the three outcomes of the spec parser, the budget floor, and
the one boundary the stop turns on. Seven tests in `capture-host/tests/test_fold_unit.py` pin what the
wrapper derives, with `systemctl` and `systemd-analyze` stubbed. One end-to-end run over 128 nights
of the smoketest corpus stopped at a deadline already past, reported `NOT_RUN` with the deadline as
its reason, excluded the 3 unexamined nights, and exited 0.

Three source-scan assertions in `tests/dex-tests.js` pinned the old text of the worker loop, the
unreached list, and the fold-verdict call. The deadline latch moves all three lines, so this change
updates those three patterns. Each one still pins the same invariant, with the new latch beside the
code-split latch.
