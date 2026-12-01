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
