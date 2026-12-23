---
bump: patch
type: fixed
---
The per-night three-corner run (`tools/stitch-31d-run.mjs`) no longer takes the mean of two files of one device that hold the same second. Such a second is absent, `shared_s` counts it per corner, and the other seconds of the night stay. `n_nights_with_overlaps` counts the scored nights with such files. A night with a corner that has files but no row has the status `no-rows`, not `parse-error`. A night with a corner whose every second is in two files has the status `shared-seconds`.
