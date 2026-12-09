---
bump: patch
type: fixed
brief: RESIDUE.md
---

The PPG foot-residual sweep printed its pre-registered four-candidate table with no night scored at
all, under exit 0. Each row read `n/a`, which is what a computed and undecided estimate looks like.
The table now refuses by name over an empty population, each Spearman row carries the count of
nights behind it, the table drops and counts a predictor that no night measured, and the run
emits its own verdict and exits 2 when it scored nothing. The amplitude and slope predictors fold
one rise per foot that has a peak, while the pairing uses every foot, so the run prints the gap between the
two beat sets.

The beat-leg closure took the nearest of three Verity candidates for every H10 beat. A beat whose
partner was absent therefore borrowed the neighbouring beat's lag and read as a genuine pair, and
nothing counted the matched set the printed ppm stands over. A partner must now sit within 150 ms of
the lag the previous block tracked to, and the record publishes the matched and unmatched beats, the
blocks formed and the blocks used. The tool refuses a malformed prediction or bar by name, instead
of entering the record as a NaN that JSON wrote as null.
