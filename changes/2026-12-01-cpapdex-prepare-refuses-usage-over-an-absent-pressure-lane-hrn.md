---
bump: patch
type: fixed
---

`cpapdex-dsp.js` `prepare()` guarded the usage-hour DENOMINATOR and left the NUMERATOR open.
`_countWhere(raw.pressure || [], …)` counts 0 over an absent lane, so a rate-carrying `raw` with no
pressure channel published `usageHours: 0.000` with `usageReason: null` beside it.
`0` is a legal mask-on count, so no consumer could separate that from a session where therapy never
started.
The EDF sibling `buildSessionFromEdf` refuses the same absence with `usageHours: null` and a named
reason, so one node answered one absence two ways.

`prepare()` now takes the sibling's criterion: one sample is what a mask-on count needs.
An absent lane reads `no-pressure-channel`, a lane carried with no sample in it reads
`empty-pressure-lane`, and a lane with samples and no rate keeps `no-sample-rate`.
The arm order names the upstream fact first, as the EDF arm does.
A lane of real samples that never rose keeps its measured `0`, and an absent argument keeps its
pinned legacy shape.

`buildSession()` read the refusal as a number one call downstream: `prepared.usageHours * 60` is 0
for `null`, so an unmeasured session published `durMin: 0.0` and an `endMs` equal to its own `t0Ms`.
It now publishes `durMin: null` and `endMs: null`, which is what the EDF sibling publishes and what
`buildNight` and `cpapdex-app.js` already read.

15 assertions pin the three refusals, the two measured controls and the night total.
Row `2026-12-01-cpapdex-prepare-answers-zero-usage-hours-for-an-absent-pressure-lane` is not on main
yet, so no closure line rides this PR.
