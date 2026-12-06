# PFN-1 — four profile surfaces state the population behind each pooled number

**Unit:** PFN-1 · **Branch:** `claude/pfn1-osp` · **Worktree:** `/srv/data/wt/wt-pfn1-osp` ·
**Base:** `1c4175d87` · **Session:** Osprey · **Date:** 2026-12-06 · **Status:** every row fixed,
45 assertions green, the full chain running

**Rule 0:** `profile surface prints a pooled median with no n and a day span of 0` →
`ext:shrike-outbox/ABS-hrvdex-summary-import-291.md`, `ext:shrike-outbox/ABS-integrator-longitudinal-trend-304.md`,
`CHANGELOG.md:963` (the profile panel and an unentered elevation). No prior unit covers these four files.

**Source:** Kestrel triage #13571 assigns reports 345, 346, 347 and 348 to this unit. Each report
holds one medium finding and one or two lows. The reports read tree `d6192a1e`.

## Verified against `1c4175d87`, file by file

- **346 A3 (hrvdex-profile.js) — HOLDS, and the defect is worse than the report.** `daySpan` answers
  `0` under two dated rows (`:117`) and the banner prints `allRows.length + ' measurements over ' +
  daySpan + ' days'` (`:150`). The date filter is `.filter((d) => !isNaN(d))` (`:115`), and
  `isNaN(null)` is FALSE, so an undated row (`_date: null`) PASSES the filter. The `(a, b) => a - b`
  sort then reads it as epoch 0, so one undated row among dated ones does not answer 0 — it answers a
  span of about 20,000 days. The honest sibling is `oxydex-profile.js:358-417`: `span` is null when
  unmeasurable, and the phrase names `spanDated` when it is below the night count.
- **345 A3 (ecgdex-profile.js) — HOLDS.** The within-night trend medians map `x.rmssd` with no finite
  filter (`:399`–`:401`), and the engine writes null for a refused epoch. The two counts never reach
  the chip.
- **345 B1 (ecgdex-profile.js) — HOLDS.** `hrmaxValid` reads `p.hrmax > rhrEff + 45` (`:269`), and
  `null + 45` is 45, so any entry at or above 140 passes with no resting HR at all.
- **348 A3 (oxydex-profile.js) — HOLDS, with one correction.** The resting-HR pill names NO count at
  all (`:417`); it does not print `allNights.length` beside the median. A reader reads it that way, because the
  pill sits in the same sentence as the `n measurements` phrase. The VO₂ median reaches the shared
  detected tier through `prefillFrom` with no count on any surface (`:448`–`:459`).
- **348 B1 (oxydex-profile.js) — HOLDS.** `hrMins`/`hrMaxes` take `n.stats.minHr` unfiltered
  (`:341`–`:342`), so one absent stat makes `Math.min` answer NaN and the falsy guard drops the pill.
- **347 A3 (glucodex-dsp.js) — HOLDS.** `targetRangeMgdl: [r.tgtLo, r.tgtHi]` sits at `:3251`, inside
  `glucoBuildSummaryExport`'s `personalization.profile`, whose own note reads
  "null = default/auto". `assumedDefaults` omits the band. Each bound carries its own origin
  (`glucoseTargetLo` / `glucoseTargetHi`, set in `glucodex-profile.js:74`-`:75`).
- **347 B1 (glucodex-profile.js) — HOLDS.** `:290` read `p.diab === 'none' ? 70 : 70`.
- **345 B2 (ecgdex-profile.js) — HOLDS.** The p5 floor maps `e.hr` with no finite filter, so a
  refused epoch sorts as 0 and at a 5 % index ONE refused epoch is the answer. The count reached no
  surface.
- **346 B1 (hrvdex-profile.js) — HOLDS.** The same `!= null` margin leg as 345 B1.
- **348 B2 (oxydex-profile.js) — HOLDS.** The p5 pill names no population.

## What landed

| file | rows | shape of the fix |
|---|---|---|
| `hrvdex-profile.js` | 346 A3, B1 | pure `hrvDaySpan` + `hrvSpanPhrase`; the date predicate asks for a finite `getTime()`, never `instanceof Date` (the headless suite builds a Date in another realm) |
| `ecgdex-profile.js` | 345 A3, B1, B2 | pure `hrvTrend` naming `nEarly`/`nLate` and a refusal reason; `hrmaxMarginChecked`; a finite p5 pool with `hrFloorEpochs` on the tile |
| `ecgdex-dsp.js` | 345 B1 | `hrMaxSource` discloses `user(margin-unchecked)` |
| `oxydex-profile.js` | 348 A3, B1, B2 | pure `oxyAutoDetect` + `oxyPoolPhrase`; finite HR extremes; a VO₂ pill with its pool |
| `glucodex-dsp.js` | 347 A3 | each target bound through `ent`/`asm` |
| `glucodex-profile.js` | 347 B1 | one threshold, not a branch that cannot branch |

`tests/run-tests.mjs` gained four env keys: `HrvDaySpan`, `HrvSpanPhrase`, `OxyPoolPhrase`,
`OxyAutoDetect`. The suite group is `PFN-1 — four profile surfaces state their population, and no
null enters a pool`, 45 assertions, `node tests/run-tests.mjs --group=PFN-1`.

**One trap the group measured:** `ECGProfile.personalize` PERSISTS its own resting HR into the
DexProfile detected tier on every call, so a later leg reads the earlier leg's 58. The group
replaces the store and calls `setDetected({})` immediately before the margin leg.

## The next step

1. Read `/srv/data/wt/osprey-logs/pfn1-gates.log` for the `EXIT=` lines. `glucodex-dsp.js` and
   `ecgdex-dsp.js` moved, so `verify-fixtures.mjs` owes a re-stamp and the second `npm run check`
   must read clean.
2. Restore every build output to main's bytes by EXPLICIT path before the commit (check 10).
3. Commit, rebase with `tools/rebase-safe.mjs`, open the PR with a real `Rule 0:` first line.
4. Name in the PR body: `ppgdex-profile.js:241` carries the same `hrmaxRejected` / `hrmaxValid`
   shape as 345 B1 and sits outside report 345's scope. A code PR may not touch `RESIDUE.md`.

## Measured elsewhere, and relevant here

`isFinite(null)` and `isNaN(null)` both read a null as 0. EVC-1 (#7282) repaired two guards of this
shape in `pulsedex-dsp.js` and `hrvdex-dsp.js` on the same day. A sweep for the pattern across the
profile files is worth one grep before the fixes land.
