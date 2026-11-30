---
bump: patch
type: fixed
---

A trio fold killed at its unit's timeout now writes the run record for the nights it reached, and names the
signal that ended it.

Measured on vigil (board #10489): the first on-box fold ran 2026-11-30 15:09:55Z and `tepna-trio-fold.service`
SIGTERMed it at the 3 h `TimeoutStartSec` with **37 of 57 nights folded and stamped**. Every per-night
`.trio-stamp` survived, because the fold writes each one as its night lands. One statement at the end of
the dispatch writes the RUN record, so `provenance/trio-fold.json` still ended at the 2026-11-26 fold:
37 nights of folding under no recorded file set, no recorded source volumes and no recorded code digest.
No later reader can rebuild that record — the box overwrites the capture tree with the next session.

`tools/trio-batch.mjs`'s pooled dispatch now answers `SIGTERM` and `SIGINT`: it writes the run record for
the nights it reached, marks every night it never looked at `not-attempted` (which is what `--skip-existing`
re-plans), then **dies by the signal** rather than by an exit code of its own, so the unit's journal line
keeps saying what ended the run (`Result=timeout`, status 15). One record per run either way — the flush and
the ordinary end of the dispatch cannot both write, because two records read as two folds of one corpus.

`tools/fold-provenance.mjs` records it: `buildRecord` carries `stoppedBy`, the signal's name or `null`. A
record written before the field existed also reads `null`, so `codeDigest` is what tells "not killed" from
"never measured".

Two cases stay uncovered, and a measurement names each one:

- The single-night in-process path folds synchronously on the main thread, so a signal handler there cannot
  run until the compute yields. A kill during a one-night fold still loses the run record.
- A killed run writes no FOLD verdict. `uploads/trio/trio-batch-verdicts.json` keeps the plan verdict it
  wrote before folding, so the absence is visible rather than wrong, and `foldVerdict`'s stop sentence
  speaks only of a code split today.
