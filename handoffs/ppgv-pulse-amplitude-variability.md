<!-- SPDX-License-Identifier: Apache-2.0 -->
# PPGV — pulse-amplitude variability in PpgDex

**state:** IN-PROGRESS
**unit:** Build `briefs/PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF.md` (owner order, board #9474; assigned by Kestrel, board #12940).
**bird:** Lark
**branch:** claude/ppgv-lrk
**worktree:** /srv/data/wt/wt-ppgv-lrk
**doc-search:** ppgdex pulse amplitude variability PPGV brief
**claim:** `PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF` (board #12946)
**stopping-point:** Two commits hold the work. Commit 1 is the DSP core: `pavSpectrum`, `pulseAmpVariability` and `PAV_CAUTION` in `ppgdex-dsp.js`, the call in `analyze` after `_clockSeam`, `pav` on the analysis object, and `pulseAmplitudeVariability` on the export. Commit 2 is the surfaces: ids `pavLfPct`, `pavHfPct`, `pavLfhf` (`experimental`, `neutral`) with three aliases in `ppgdex-registry.js`, and the table section with the caution row `#pavCaution` in `ppgdex-app.js`. Green on that state: `npm run typecheck`; biome at error level on the four changed files; the group `pulse-amplitude variability` in `tests/dex-tests.js`, 17 of 17. NOT run: `build.mjs`, the goldens, `npm run check`, the browser gates, `verify-fixtures`. `analyze` has not yet run end to end on a real record with the new call.
**next-step:** Run `node tools/build.mjs --app PpgDex` and `node tools/regen-ppgdex-goldens.mjs`, and read one regenerated export for a sane `pulseAmplitudeVariability` block. That is the first end-to-end run of the new call in `analyze`.
**done-when:** Every box of the brief's section 7 is ticked, the gates of its section 6 pass, and the PR carries no build output.

## Design decisions (board decision post names them)

1. **Spectrum: Lomb-Scargle on the accepted beats, not spline, 4 Hz and Welch.** The brief's section 2.2
   says the repo already owns the spline and Welch path for HRV. It does not: `git grep` finds no
   spline and no Welch, and PpgDex HRV uses `lombScargle` (`ppgdex-dsp.js:4759`). A spline also
   interpolates across a rejected beat, which condition 5 forbids. Bands and window stay Kiselev's.
2. **`lombScargle` is not called directly.** It reads its values as milliseconds of interval
   (`_meanPPIs`, the ms² rounding), so an amplitude series needs its own small periodogram kernel.
3. **TP** is the power from the window's resolution floor (1 / span) to 0.4 Hz, after a linear detrend.
4. **Minimum accepted beats in a window: 60**, pre-stated before any data is read. Reason: a mean
   beat rate of 0.5 Hz puts the mean Nyquist at 0.25 Hz, above the whole LF band.
5. **Accepted beat:** in `cons` after the gap and ref-flat drops, finite `bp[peak] - bp[foot]`, and
   SQI of 0.5 or more with an uncovered motion cell read as 1, as the PPI clean mask does (`:7451`).
6. **Time gap:** a step of more than `PPG_BEAT_GAP_SEC` (5 s) between two samples of `relSec`.
7. **Clock seam:** `rec.clockResyncs[].idx` and `placeRecordedPpgSeams(...).seamIdx`, as sample indices.
8. A window with zero amplitude variance answers `null` with reason `no-amplitude-variance`.

## Anchors in `ppgdex-dsp.js` (origin/main `8c7763071`)

- `analyze` `:7000`; `bp` `:7071`; `cons` `:7072`; ref-flat amplitude loop `:7114`; gap drop `:7150`;
  `sqi` `:7189`; `peakSec` `:7198`; seam placement `:7290`; analysis object `return` `:8181`.
- `lombScargle` `:4759`; `ppgSpanSupport` `:4730`; `median` helper is in scope.

## Still to do, in order

1. Build and goldens (next-step above). Fix what the first end-to-end run shows.
2. `ppgdex-cross.js`: read the `registry-defs-parity` group in `tests/dex-tests.js` and decide whether
   the three ids need a `*_DEFS` row. No cross-night trend is in the brief, so the recommendation
   is no row unless the gate asks.
3. Citation: the DOI `10.3390/biomedicines12092088` now sits in `ppgdex-dsp.js` and
   `ppgdex-registry.js`, so this PR owes the `citation-ledger` row. Read the `cite-literature` skill.
4. Reference guide (`docs/PpgDex Reference.html` is a build output; find its source): method, bands,
   window, absence rules, citation, the caution. Gate `cohesion-badges` holds guide grades to the registry.
5. Check A and Check B: one new tool (run `node tools/name-lease.mjs tools/<name>.mjs` first), two
   `tepna.verdict/1` objects, registered per the `emit-a-verdict` skill. Corpus at
   `/srv/data/tepna-corpus/uploads/captures`. Check A: Spearman rho of `LF%` between Verity and O2Ring
   on windows both hold, rho of 0.4 or more tracks, UNDERPOWERED under 30 windows. Check B: absolute
   rho between amplitude `LF%` and HRV `LF%` under 0.3. Check B needs an HRV LF share per 120 s
   window, which the node does not publish today. Aggregates only reach the repo; no per-night value.
6. Brief: tick the section 7 boxes, move the status line, and add the declared departures (decisions
   1 to 4 and 8 below). `guard-stale-brief.sh` reads local `origin/main`; fetch first.
7. Changeset: `node tools/new-changeset.mjs --slug=ppgv-pulse-amplitude-variability --bump=minor --type=added`.
8. Full gates per the `rebundle-and-gate` skill, restore build outputs to main's bytes, then
   `node tools/pr-open.mjs --as lark` (if it refuses the name `lark`, as `board-note.mjs` does, tell Kestrel).

## Open questions

- The root checkout `~/Tepna` cannot fast-forward: an untracked `handoffs/gx1-glucodex-compression-and-bridge.md`
  sits there. Lark did not write it and did not remove it. Reported to Kestrel.
