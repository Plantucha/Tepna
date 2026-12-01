---
bump: patch
type: fixed
---

Three analysis-lane timestamp parsers now range-check their components before they build an instant.
Each one answers `null` with a named reason where it used to answer a rolled date or `NaN`.

This unit triaged the eleven Shrike `2026-12-01-CLOCK-*` re-audit reports against the Clock Contract
on `origin/main`. All three files below hold the same bytes on the audit ref `75bcfe0b2` and on main.
So this unit re-verified every finding in the source it names.

Five findings are real, and this changeset carries the fix for all five. Four UNSURE findings and two
clean files stand unchanged. The PR body gives the reason for each one.

**§2.7 — `Date.UTC` rolls an out-of-range component onto a wrong instant, and says nothing.**

`resp-acc-analysis.js` read the ResMed EDF header fields `startdate` and `starttime` through
`split('.')` and `parseInt`, straight into `Date.UTC`. It held two copies of that shape, one in
`readEDF` and one in `readAnnotations`. A header of `30.02.26` published 2 March. A blank `startdate`
published `NaN` as the session anchor.

Both readers now call one `edfHeaderMs`, which answers `null`. Each reader carries
`startMsReason: 'edf-header-unreadable'` beside the null. `startMs` places every absolute event time
the page reports, and it sets `accT0`. A rolled header moved a whole night.

`resp-acc-analysis-app.js` built the CPAP night key and the drift fit's `dayNum` from eight filename
digits. It checked no calendar. `sessionStamp` matches `\d{8}` and `\d{6}`, so
`…_20260230_230000_ACC.txt` keyed `20260302`. That key paired the 2 March flow file. The fit then
plotted the night's drift point on 2 March.

The validation, the noon fold and the key format now live in `RespAccAnalysis.sessionStampMs`. That
function sits in the pure module for the reason `sessionStamp` sits there: no test runner loads the
app layer. A parser that decides which nights a paper may see must be gateable. The page now counts
and logs an impossible stamp as `badStamp`.

The downstream half carried the real risk. `null + onsetSec * 1000` is not `NaN`. It is 1970. And
`t0 - null` is `t0`, so an absent anchor would have passed the ACC's own t0 off as the clock offset.
Both consumers now refuse, and both name the reason. The under-5 anchor message names every clockless
`_EVE.edf` file.

**§2.7 and §3 — `sensor-trio-power-analysis.js` owned the right validator. Its row parser went around it.**

`parseTimestamp` fed `(\d{2})` captures to `Date.UTC`, so `2026-13-45T25:99:99` rolled onto
2027-02-15. Both branches now call the file's own `_mkTMs`. Its 14-digit filename stamp already used
that validator.

The parser also hard-coded DMY, while `_rowTMs` in the same file scanned for §3's order lock. Two
parsers disagreed about one vendor format. Under the hard-coded order, an unambiguous `10/13/2026`
put 13 in the month slot and rolled to 2027-01-10. Day 13 must lock MDY.

One function, `_dmyLock`, now holds the lock, and both ring parsers call it. `bpmMap` locks over every
line of the O2Ring CSV before it reads a row. `bpmMap` keys the HR map by second, and the fused
estimate aligns that map against the H10 and Verity series. The error reached past the corrupt row.

Three new test groups hold all of it, with 60 assertions. `resp-acc-analysis.js` is a loaded module in
both lanes, so its legs run the real functions. Every refusal leg names the old rolled value, rather
than asserting "not null". The two source-only files take source-text legs over sliced function
bodies. Every group opens on an anti-vacuity leg.
