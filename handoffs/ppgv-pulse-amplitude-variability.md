<!-- SPDX-License-Identifier: Apache-2.0 -->
# PPGV — pulse-amplitude variability in PpgDex

**state:** IN-PROGRESS
**unit:** Build `briefs/PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF.md` (owner order, board #9474; assigned by Kestrel, board #12940).
**bird:** Lark
**branch:** claude/ppgv-lrk
**worktree:** /srv/data/wt/wt-ppgv-lrk
**doc-search:** ppgdex pulse amplitude variability PPGV brief

**claim:** `PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF` (board #12946)

## Stopping point

Four commits hold the work: the DSP core, the registry ids with the app section, the end-to-end test with the fixtures, and the gate fixes.

`npm run check` ran once: 73 of 77 steps green. The four red steps and their fixes are in commit 4.

- `test:par`: each registry id needs an emitted key. `analyze` now returns `pavLfPct`, `pavHfPct` and `pavLfhf` flat.
- `verify:absence-regression`: the refusal counter no longer uses the `|| 0` form.
- `verify:pr-compliance`: this file failed the writing rules.
- `verify:fixture-currency`: the corpus-backed fixture needs `node tools/verify-fixtures.mjs`.

`PpgDex.html` is built in the tree and uncommitted. Restore it to main's bytes before the PR.

The block `pulseAmplitudeVariability` is on the full analysis export only. The node-export goldens do not carry it, and the brief names no node-export field.

## Next step

Read the corpus run of `tools/ppgv-checks.mjs`. It writes both verdicts to the session scratchpad as `ppgv_checks.json`. If the scratchpad is gone, run `node tools/ppgv-checks.mjs --out analysis/ppgv_checks_2026-12-05.json` again; it reads `/srv/data/tepna-corpus/uploads/captures`.

Then commit the two verdicts as `analysis/ppgv_checks_2026-12-05.json`. Write both results into the brief's section 5 as they came, and tick the Check A and B box.

Commit 6 holds the tool and its row in `tools/verdict-adoption.json`. Its selftest passes 11 of 11, and `verify:verdict-adoption` is green.

Items 2, 3, 4, 6 and 7 are DONE in commit 5.

- Item 2: `registry-defs-parity` asks for no `*_DEFS` row.
- Item 3: the DOI already has its row in `audits/CITATION-VERIFICATION-2026-08-05.json`, and the `citation-ledger` group is green.
- Item 4: the card is in `PpgDex Reference.html` at the root, which is the authored source. `cohesion-badges` is green.
- Item 6: the brief reads IN-PROGRESS, has six ticks and the new section 2.4. Four boxes stay open. The badge box waits for the browser gate. The guide box waits for review. The Check A and B box and the gates box wait for their work.
- Item 7: the changeset is `changes/2026-12-05-ppgv-pulse-amplitude-variability.md`.

After item 5: `npm run gates:browser:local`, one more `npm run check`, restore every build output to main's bytes (`git status --short` lists them), then the PR.

## Done when

The brief's section 7 has a tick in each box, the gates of its section 6 pass, and the PR carries no build output.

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

1. DONE. Build and goldens ran; the first end-to-end run was clean.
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
