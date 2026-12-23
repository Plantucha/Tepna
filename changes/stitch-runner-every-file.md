---
bump: patch
type: fixed
---
The per-night three-corner run (`tools/stitch-31d-run.mjs`) reads every file of a night, in the order of the start stamp in the name. It took the first name that the directory gave. The score of a night with a reconnect thus stood on one part. It also skips the `#` lines before the column names. Each night in `RESULT.json` now counts its files per corner and names each lost file with a reason. `n_nights_with_lost_files` counts the scored nights that lost a file.

The run verdict of the stitch counts a night as checked only when it gave rows to at least one input. It is `NOT_RUN` when no night gave a row.
