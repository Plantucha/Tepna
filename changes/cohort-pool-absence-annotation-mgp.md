---
bump: patch
type: fixed
brief: none
---

Four cohort-pool sites read an absence as a measurement (CLAUDE.md §∅, board #10865, Tern batch 1).

`cohort-worker.js` dropped a CGM day and a coupling night through a bare `catch {}`. Both sites now push a named refusal row, and the consumers count it.

The four pool pages advanced over a job that posted `{ done, error }`, so each run reported an N over a quietly smaller population. Each page now carries a `JOB_ERRORS` count in its status line, its checkpoint and its export, as `qrs-yield-analysis.js` does: `nights-icc-analysis.js`, `cgm-hrv-coupling-analysis.js`, `treatment-response-analysis.js` and `hrv-confound-analysis.js`.

`qrs-yield-worker.js` published `lagMs: 0` when the detector found no beats. Now `median([])` returns null and the publish writes null. A separate numeric `lagForMatch` keeps the two matching loops intact.

`tests/oxy-hang.worker.js` counted a night whose parse returned no rows. It now skips that night and reports the empty parses beside the count.

One new test group in `tests/dex-tests.js` executes `median` and all four `jobNote` builders, each with a measured-zero control.

Nine more analysis-page sites from Tern batch 11 (plus Y-2 from batch 10) published a number nobody measured.

`analysis-stats.js bestSplit` located a change point in a FLAT series and published `r2: 0` beside it. A series with no variance now refuses.

`hrv-confound-analysis.js pearson` returned 0 when either side had no variance, which reads as a measured absence of association. It returns null, and the display prints `not measured`. With no healthy-arm reference the adjusted ROC scored an arm over fabricated expectations; it now refuses that arm and keeps the raw one.

`cgm-hrv-coupling-analysis.js` printed the POOLED r under a within-patient label. The within-patient hero is the within-patient r, or an em dash.

`nights-icc-analysis.js` counted a subject measured on no arm in `nSubjects`. It also filled its latent arms from every ground-truth night, while the measured arms held only the nights a detector scored. The non-circular note thus compared two ICCs over different populations. Each latent night now pairs to its measured occasion: ODI on the night start within an hour, rMSSD on the night number. The status line, the checkpoint and the export carry both the empty subjects and the unpaired nights.

`qrs-yield-analysis.js` dropped a per-arm refusal the worker named inside a SUCCESSFUL job, with no error and no count. `ARM_ERRORS` now carries it to the status line and the export. A refused percentage still wore a `%`. The unit now sits inside the measured branch, and the unit-less formatter is gone. A window with no apnea truth took `recall = 1` and painted itself the best colour. It now refuses and paints a neutral grey.

A second test group executes `bestSplit`, `pearson`, `nearestT0` and both percentage formatters, and holds each source-level fix with a leg that reds without it.
