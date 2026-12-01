---
bump: patch
type: fixed
brief: none
---

The Nights page read a torn stream as whole, because its holes set the cut that had to find them.

`nights_index._cadence_gap` states the gap threshold for one stream: `max(2 s, 5 × the p95 step over
the first 2 000 rows)`. The p95 ran over every step in the head, and a hole is a step. So a head more
than 5 % holes puts a hole AT the p95, and five times a hole is wider than that hole. Every hole then
falls under the cut.

A stream of 60 bursts, each 19 rows at 1 s with a 30 s hole behind it, measured this on 2026-12-01. It
holds 37 % of its span. The old cut read 155 s, `fragments: 1` and `coverage: 1.0`. The page showed a
whole night.

`coverage` also decides which cell pays for the wear read. A cell above 0.95 has nothing to explain, so
the torn night went unexplained as well as uncounted.

## The cadence now comes from the head without its own holes

`_cadence_steps` takes the step list and returns the subset that states cadence:

- A 0 s step states no cadence. The Verity PPI arrives in batches whose rows share one stamp, so four
  steps in five are 0 s. The centre reads over the nonzero steps only.
- The centre is their p25. A median fails here: with more holes than cadence steps the median is itself
  a hole, and the cut returns to five times a hole.
- A step above five times that centre is a hole, so it leaves the distribution.

The cut is then 5 × the p95 of what survives, floored at 2 s as before. Below 20 steps either side of
the hole test the floor stands: too little to know the cadence, and the floor is the honest answer.

The same stream now reads `gap_s` 5.0, `fragments: 60`, `coverage: 0.371` and `gaps_s` 1829 s of a
2 909 s span. Every real stream keeps the cut it had: ECG at 0.008 s holds the 2 s floor, the ring's
CSV at 1 Hz reads 5 s, and the Verity PPI at 5 s reads 25 s. The 150 tests of the file pass unchanged.

Five tests carry the new decisions. Each one names a boundary, and a hand plant of the mutant on that
boundary reds the test written for it.
