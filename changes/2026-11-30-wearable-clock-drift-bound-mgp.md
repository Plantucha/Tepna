---
bump: patch
type: changed
---

The clock-drift paper's known-answer control now binds to a committed record, and the counts that do not
reproduce say so.

`papers/wearable-clock-drift.html` carried no `CLAIM` marker and no `TABLE-PROVENANCE` stamp, so the
suite's resolver had nothing to read there. It is one of the papers residue row
`2026-11-08-twenty-papers-carry-no-claim-marker-and-the-resolver-skips-papers` holds, and the baseline of
`tools/paper-claim-marker-baseline.json` drops it: 4 grandfathered papers become 3.

Section 3.4 states the known-answer control of `tools/acc-acc-control.mjs` from a July run that git never
held. `analysis/published-numbers/null-calibration-2026-11-25.json` is a committed run of the same tool
over the same night window (2026-07-16 to 2026-07-28, 13 nights), so the section now carries 15 `CLAIM`
markers over 13 of its pointers:

- The design bound, which decides the withdrawal: 121 samples over 24,001 candidate lags give an expected
  best spurious correlation of 0.408 against the wide search's threshold of 0.35, where the design range
  carries 0.358 against 0.6. Every one of these recomputes in closed form and agrees with the paper.
- The dose-response, which moved. The run recovers the planted -39 min on 2 of 13 nights at +-15 s, and attenuates
  it to -22.91 min, where the section states 1 of 13 at -14.3 min; at +-60 s it is 3 of 12 at -24.38 min,
  where the section states 3 of 13 at -27.3 min. The section keeps its own numbers and the added block
  states both, because the July run is not re-runnable and a re-measurement is a different run, not a
  correction of the record of one.
- The +-240 s arm is not re-measured. It carries 16 times the samples per candidate lag and priced at about
  10 h over these nights, so the added block calls the stated -31.4 min at 6 of 13 unverified and puts no
  number in its place.

No conclusion of the paper changes: the gate is inoperative in the wide search and operative at the design
range, and that rests on the bound, not on the per-night counts.
