---
bump: patch
type: changed
brief: HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md
---

The held-out respiratory-rate run reads 4.6 breaths per minute below the belt reference, and a median
bias alone cannot say whether the estimate tracks the reference at all. `nsrr-resprate-validate`
`liveStat()` now publishes two rank coefficients on `detail` for every run: the agreement between the
estimate and the belt reference, and the CONTROL agreement between the two belts. Ranks average over a
tie run, because the estimate lands on a 20-point grid. A constant series, or a slice under three
records, publishes "not computable" with the reason, never 0.

`nsrr-score-pool` `poolVerdict()` dropped `stat.detail` on the floor, so a scorer that published its own
diagnosis shipped a verdict without it. The pool now carries `detail` into `result` when a scorer
publishes one, and writes no key at all when it does not.

`HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md` §5e records what the reproduction at `c9432d64c` measured
on the same slice: the bias repeats at -4.64 brpm over 310 control-clean records of 500 offered, the
rank agreement with the reference reads -0.03, and the belt-to-belt control reads 0.99. So the FAIL is
not a calibration offset. §5e also corrects PR #6404, where I wrote that the 0.13-0.33 Hz truncation
explains the sign of the bias. It does not: 1.3 % of belt rates exceed the ceiling, and the bias over
records inside the reportable range is unchanged.

No bundle, no ledger and no exported value moved. Row
`2026-11-30-the-resprate-scorer-sits-46-brpm-below-the-belt` stays open.
