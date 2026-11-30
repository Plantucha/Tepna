---
bump: patch
type: fixed
brief: VIGIL-SELF-SUSTAINED-FOLDING-2026-09-01-BRIEF.md
---

State the outcome of a trio fold that a signal kills.

`tools/trio-batch.mjs` now writes the fold verdict on the same path as the run
record, and the verdict names the signal that ended the run.

Two defects, one cause: the dispatch wrote the fold verdict in its last
statement. A SIGTERM at the unit's `TimeoutStartSec` therefore left
`trio-batch-verdicts.json` holding the PLAN verdict alone. That verdict decided
admission before any node ran, so the one machine-readable file on disk read as
a run that went fine. #6354 moved the run record out of that last statement, and
the verdict stayed in it. The verdict now rides with the record: one path writes
both, and a kill between them is no longer possible.

The second defect is the cause. `foldVerdict` built its stop sentence as "the
run stopped at a code split" whatever stopped the run, because a code split was
the only stop the fold knew at the time. A killed run would have published that
sentence as its reason, and it names a cause that did not happen.

`stopSentence` now reads what the caller measured. A signal reads "the run was
killed by SIGTERM". A split still reads "the run stopped at a code split
(code-split)". A kill that lands on a run already stopped at a split reports
both, because the operator needs the split to decide whether to resume. A stop
that the caller states in neither field says only that the run stopped: a cause
fitted to whichever field is present is the absence-as-value shape.

The arithmetic of a killed run is the arithmetic of a code split, which #6354's
predecessor already settled. The nights nobody looked at are EXCLUDED, so the
verdict goes UNDERPOWERED over a population it cannot speak for instead of
counting their zero exports as nights that failed. A kill before the first night
lands reads NOT_RUN, and it still says what killed it.

`tests/trio-fold-flush-tests.mjs` grew 8 legs, for 22 over 1.4 s. It kills a
real fold over a synthetic corpus and reads both artifacts. Main's orchestrator
reds the leg that asks for the verdict. A hand plant of the old hardcoded
sentence reds the two legs that read the cause, and three more under
`--selftest`.

What this does NOT cover. The single-night in-process path installs no flush, so
a kill there still writes nothing; it folds one night and the resume re-plans it.
The verdict counts a night still folding at the signal on the exports it holds
by then, which is what the resume reads from disk.
