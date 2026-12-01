---
bump: patch
type: fixed
---

The Clock-Contract re-audit of the app and render surfaces (23 files: ten `*-render.js`, twelve
`*-app.js` and `resp-acc-analysis-app.js`) named three sites. This PR fixes all three and pins them
with a 40-assertion group in `tests/dex-tests.js`.

`pulsedex-app.js` `_pdT0FromName` bounded the RANGES of six filename digit slices (`d >= 1 && d <= 31`)
and handed them to `Date.UTC`, which §2.7 forbids: `rr_20260230_222133_PPI.txt` passed the guard and
`Date.UTC` dated the recording 2026-03-02. This is the §4 anchor, not a label — `t0Ms` names the export
file, orders `PulseCross.crossNightBlock` and places the Integrator swimlane — so a rolled day moved a
whole night with nothing flagged. The function now delegates to `DexClock.fileStamp`, which scans the
maximal digit runs from the right, bounds each candidate and validates it through `parseTimestamp`'s
14-digit branch. PulseDex carries no `dex-ingest.js`, and it does carry `clock.js`, so the delegation
single-sources the rule rather than copying a third round-trip. A 14-digit device id beside the session
stamp now loses to the session stamp, and a 15-digit run no longer reads as a stamp with a spare
digit.

`integrator-render.js` `renderTimeline` answered an absent axis with `Date.now()`, which draws every
lane against the hour the page happened to open. The `!r.dateUnknown` filter above it makes that
unreachable today, and the way in was its own defect: `null < t0` is TRUE, so one null-stamped event
pulled the axis to `null` and then to now(). The event loop now ignores a non-finite stamp, and a
timeline with no readable bound refuses with the empty state and says why.

`glucodex-app.js` built a `new Date(ecgStartMs)`, mutated it with `setHours(0, 0, 0, 0)` and never read
it. On a floating `tMs` that is midnight in the VIEWER's zone, so the obvious next edit would have made
the "same calendar night?" verdict differ by whole hours between two readers of one export, while the
date printed beside it stays UTC (§5). This PR deletes the dead value; the overlap test already
bounded the CGM window against `ecgStartMs` in floating ms.

The one REAL finding of the re-audit, `resp-acc-analysis-app.js` building a night key and a drift-fit
`dayNum` from eight filename digits, is already closed on main by #6448. The new group pins it: the
loader takes its key from `sessionStampMs`, reports an impossible stamp instead of dropping it, and the
page builds no instant of its own.

Nineteen of the 23 reports carried no finding, and an independent scan of the whole population agrees —
no local getter, no local setter, no `Date.parse`, no `new Date(<string>)` and no un-zoned `toLocale*`
date print survives in any of the 23 files.

`manifestHash` moved on three bundles: PulseDex `66c0459f348b` → `7c7788fa4501`, GlucoDex
`e40708178a59` → `2909ba049b47`, Integrator `ab6d2a2a7e1f` → `eedbe786cf1d`. No `computeHash` moved, so
no fixture owes re-verification.
