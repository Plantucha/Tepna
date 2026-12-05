<!-- SPDX-License-Identifier: Apache-2.0 -->
# PPGV — pulse-amplitude variability in PpgDex

**state:** PR-OPEN
**unit:** Build `briefs/PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF.md` (owner order, board #9474; assigned by Kestrel, board #12940).
**bird:** Lark
**branch:** claude/ppgv-lrk
**worktree:** /srv/data/wt/wt-ppgv-lrk
**doc-search:** ppgdex pulse amplitude variability PPGV brief

**claim:** `PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF` (board #12946)

## Stopping point

The branch holds the whole build and a merge of `origin/main`. `npm run check` passed all 77 steps on the merged tree.

The local browser lane reached no verdict. `npm run gates:browser:local` stopped at the browser launch two times, and it printed no gate line in 50 minutes. Other worktrees on the rig show the same idle lane. The CI browser lane decides.

Checks A and B ran two times with the same results. Both missed their criteria, and the brief's section 5.1 records them.

## Next step

The brief reads DONE. The required CI check `browser-gates` runs when the walker takes the PR out of draft, and the PR cannot merge before it passes. If that check fails, fix the cause in this worktree and push one time.

If main moves a PpgDex input, merge `origin/main`, rebuild, regenerate the PpgDex fixtures, run `node tools/verify-fixtures.mjs` and push one time. Do not rebase with force.

After the merge, run `node tools/wt-done.mjs /srv/data/wt/wt-ppgv-lrk` from `~/Tepna`. Remove the `node_modules` symlink first.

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

## Open questions

- The root checkout `~/Tepna` cannot fast-forward: an untracked `handoffs/gx1-glucodex-compression-and-bridge.md`
  sits there. Lark did not write it and did not remove it. Reported to Kestrel.
