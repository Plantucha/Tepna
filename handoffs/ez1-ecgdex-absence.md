# EZ-1 — ECGDex: seven absence fixes from Tern batches 239 and 255 (Petrel)

- Branch `claude/ez1-ptr`, worktree `wt-ez1-ptr`. Trailer `Fleet-Session: Petrel`.
- Definition: the Tern finding in board entry #12953 (thread 7), the rows marked "FIX, EZ-1".
- Claim: board entry #13118. Kestrel's decision: #13116.
- EH-2 (rook) rebases on this unit. Do not fold its items F1 to F6 of entry #13112 into this unit.
- KL-2 (the Klimbat strap network) opens after this unit merges.

## Items, in order (re-find each site by content, the line numbers are of main `1f6c6941e`)

1. **239 S2, first.** `ecgdex-dsp.js:3911` `_base` comes from `_rrOnly` (`:3882`), which drops only
   the intervals across a removed span. `_blankSec` (`:4014`, built from `rec.blankingSpans` through
   `_foldToBeatSec` at `:4006`) goes to `epochEngine` only (`:4035`).

   Plan: hoist the `_blankGaps`,
   `_foldToBeatSec` and `_blankSec` block above `:3882`. Build a mask of each interval whose beat
   `tt[i]` sits in a blanking span. Drop those intervals from the set that `_base` reads. Below two
   intervals, `hr`, `meanRR` and `dispHr` refuse with a named reason (`noInterval` at `:3910` is the
   model). Check that the cross row drops the night through its null filter.
2. **255 F1.** `:1280` `const repl = med || nn[k + 1] || nn[k - 1];` takes a neighbour with no range
   check. Take only an in-range neighbour. With none, keep the value and its absence mark.
3. **255 F2.** `:3933`, `:4555`, `:4561`: grade the record from the beat-covered minutes, and print
   them in the message.
4. **255 F3.** `:2063-2072`, `:2152`: carry the short-gap seconds on the epoch row beside `coveredSec`.
5. **255 I2.** `:2720`: the CVHR floor returns a `reason`.
6. **239 S4.** `ecgdex-app.js:1165` and `ecgdex-morph.js:374-396`: break the QTc trend line where a
   15 min window has no valid delineation.
7. **255 I1.** `:4543`: the word "withheld" becomes "annotated".

## Stopping point

Item 1 is done and committed (a checkpoint commit, not pushed). `ecgdex-dsp.js`: the blanking block moved above
`_rrOnly`, `_rrMeasured` feeds `_base`, `noIntervalReason` adds the reason `blanking-span`, and
`sidecarEpochEffect.blankedIntervals` publishes the count. `tests/dex-tests.js`: the group
"∅ ECGDex — the night mean HR drops each interval whose beat sits in a blanking span (239 S2)"
passes with 10 assertions. Run it with `node tests/run-tests.mjs --group="239 S2"`.

Not done for item 1: check each surface that explains `hrvAbsentReason` for the new reason
`blanking-span` (`grep -n "no-interval-series" ecgdex-*.js`), and check the cross row's null filter.

Item 2 is done and committed with item 1: `_usable` in `buildNN`, and the group "255 F1" passes
with 9 assertions.

Item 3 is done and committed: `coveredSec` feeds `longRec` and the tier, and the group "255 F2"
passes with 7 assertions.

Item 4 is done and committed: `_epShortGap` writes `shortGapSec` on each epoch row and in both
exports, and the group "255 F3" passes with 8 assertions.

Items 5, 6 and 7 are done and committed. Item 5: the reason `N beats < 60`, group "255 I2". Item 6:
`qtcTrendPoints` in `ecgdex-render.js`, wired in `ecgdex-app.js`, group "239 S4". Item 7: the word
"annotated", held inside the group "255 F2".

Typecheck, lint, `build.mjs --all` and the ECGDex fixture regeneration ran clean. The changeset exists.
The first `verify-fixtures` run reded on the group "the spectrum names its own basis": the band rows
took `blanking-span`. Fixed, not yet committed: the DSP keeps the spectrum's own `bandsAbsentReason`,
and `hrvFamilyWhy` in `ecgdex-app.js` keeps a spectral row off that one reason.

A second red was one source-scan assertion on the metric-table mapper line; `hrvRowNote` keeps that
line whole. The third `verify-fixtures` run was green and stamped the corpus-backed ECGDex fixture.

Next step: land the PR through the queue. After the merge, run `node tools/wt-done.mjs` on the
worktree and start KL-2.

## Rules

Each item gets a plant-backed test in `tests/dex-tests.js`. The DSP moves the ECGDex bundle and each
carrier: run the `rebundle-and-gate` skill with `build.mjs --all`, regenerate the ECGDex goldens, run
`tools/verify-fixtures.mjs`, and restore each build output before the commit.
