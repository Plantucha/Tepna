---
bump: patch
type: fixed
brief: none
---

A fold that no rule decided now says so, and the RTC span refuses over it.

`LocalStampResolver` resolves a repeated-hour stamp by monotonicity, which reads the series' own
cadence. The rule holds while the step it implies is shorter than the fold. After a gap that already
reaches the fold offset, fold 1 implies no stranger a step than fold 0, so nothing decides and
`ambiguous_unresolved` stayed at 0 over a guess. The resolved value does not move. The counter now
reports the guess.

`nightqc.rtc_drift_summary` walks those stamps with no device clock, so it is the caller that cannot
tell a decided fold from a guessed one. Its `span_h` could read an hour short with no flag. It now
reports `null` with a new `span_h_reason` of `unresolved-fold`, as `file_host_span_sec` refuses a
whole file over the same hour. An unparsable stamp carries its own reason, and never a borrowed one.
`reads`, both offsets and `drift_s` need no fold, so they still answer.

Tern batch 33 row LS1 (board #11147).

The same summary measured a free run it never watched. With one readback, `drift_s` subtracted one
offset from itself and read `0.0`. That is the value two agreeing reads give, so `qc_digest` printed
`RTC +0s` for a night nothing watched. `span_h` read `0.0` for the same reason.

Both now refuse with a reason of `single-read`, and `drift_s_reason` joins the record. The digest
prints that reason in the number's place. It keeps the segment and the `⚠reset` flag, because a
battery event can arrive on the first readback. `reads`, both offsets, `resets` and `pushes` still
answer: one read measures each of those.

Tern batch 37 rows D1 and D2 (board #11181).

`resolve_ms` now counts in ONE place. Each fold branch had its own increment, and the copy in the
first-stamp branch can never run twice, so no input separates `= 1` from `+= 1` there. The branches
set a flag and the accumulation happens once. That flag is read by one truthiness test, so
`False` -> `None` moves nothing. `tools/mutate-equivalence.json` holds that mutant with its probe.

The null closes one more arm downstream. `qc_digest` cross-checks the `.dat` fit's `lag_s` against
`drift_s`, and the comparison already guarded against a null. What it guarded was the manufactured
zero: a single readback made a 7 s lag print `⚠±7s` over a night nothing watched, and a lag under a
second read as agreement with the same nothing. The guard now holds, so the lag prints alone beside
the reason. Two reads that measure a 0 s free run still raise the flag. Shrike read that site, and
Tern left it unjudged (board #11284).
