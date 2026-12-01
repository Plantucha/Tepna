---
bump: patch
type: changed
brief: RESIDUE.md
---

`tools/trio-batch.mjs` planned the nights date-ascending, and the pool folded them in that order. On
the capture box that order starves the newest nights. The dispatch order is now newest-first, and
`--oldest-first` restores the old order.

## The livelock, measured on vigil over 2026-11-10 → 2026-12-01

Three facts compose, and no one of them is a defect alone.

1. The unit kills the run. `tepna-fold.service` sets `TimeoutStartSec=10800`, and the run reaches it.
   It folded 38 of 57 nights at 4.71 min/night, then took SIGTERM.
2. `CODE_DIGEST` covers 13 compute modules. One of them moved on 26 of the 31 November days. So
   every `.trio-stamp` was void, and `--skip-existing` skipped nothing.
3. The plan was date-ascending, so the kill always cut the same tail.

Each run therefore re-folded the same oldest nights. Each run died in the same place. No run ever
reached the newest nights. The 19 eligible nights after 2026-11-10 hold no export, and no further run
under the old order would have produced one.

Newest-first inverts that outcome. A killed run delivers last night's capture. The backlog
accumulates at the old end of the calendar, where the inputs no longer change.

## What moved

- `dispatchOrder(nights, oldestFirst)` orders the plan. It is pure, and it copies rather than sorting
  in place. `--selftest` pins it with seven known answers.
- `--limit n` now cuts the end of the dispatch order. It names the n nights that will run. No unit,
  script or CI job passes `--limit` to this tool.
- The run line names the order it used, so the journal states it.
- The ledger and the fold verdict read the planned set in KEY order. `fileSetDigest` already sorts
  its own rows. So both artifacts stay byte-identical whichever direction the pool ran.

I proved the wiring with a dry run over `/srv/data/tepna-corpus/uploads`. It planned 92 nights and
printed them newest-first, from 2026-10-06 down. The comparator alone could not prove this, because
the dispatch needs a corpus and a process pool.

## What this changeset does not do

The deadline is a separate unit. A `--deadline` flag would stop the run between nights and name the
partial state. That flag does not change WHICH nights the run folds, so it does not belong here.

The stamp rules do not move either. A re-fold under a moved compute closure is provenance-correct.
