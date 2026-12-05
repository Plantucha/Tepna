<!-- SPDX-License-Identifier: Apache-2.0 -->
# HQ-1 — HRVDex: absent counts and a zero band power

**state:** IN-PROGRESS
**unit:** Seven Tern findings in HRVDex, one PR (Kestrel; Tern batches 203, 230 and the S1 and S2 batch).
**bird:** Lark
**branch:** claude/hq1-lrk
**worktree:** /srv/data/wt/wt-hq1-lrk
**doc-search:** HQ-1 hrvdex zero band power momentum count smooth hole

**claim:** `HQ-1-hrvdex-absent-counts-and-zero-band-power` (board #13142)

## Scope, one item for each finding

1. 252 F1: a vendor `HF` cell of 0 reads as a band power. `d_lfhf` refuses it, but `d_hfnu` and `d_lfnu` publish from it. Gate both on a positive band. Two pinned test rows move.
2. 252 F2: `hrvdex-cross.js` has `weightOf: () => 1`. A row with no `_beats` must answer `null`. The 7-day window states how many rows stated a count.
3. 238 S3: `smooth` in `hrvdex-dsp.js` puts a trailing mean at an index with no value. Keep the hole. One pin moves on purpose.
4. 238 S2: publish `d_hrv_momentum_n` beside `d_hrv_momentum`. Print it on the chip and the tile in `hrvdex-render.js`.
5. S1: print `d_vo2_roll7_n` on the VO2 7-day tile, and the SDNN count on the SDNN z alert.
6. S2: the stage sum gives a span only when all four buckets are present. If not, the span is `null` with a named reason.
7. 281 F1 (board #13141): the date-order scan collects the Date and Time cells before the cell-count test. One test: a file whose only proof line has a wrong cell count.

## Stopping point

The seven items are built, with a group of 38 assertions. `npm run check` passed all 77 steps before the last merge of main. After that merge the build, the fixtures and the 94 HRVDex groups passed.

Two decisions are mine and the PR body names them. `d_rmssd7_n` keeps its meaning, and the new field is `d_rmssd7_beats_n`. A row with no beat count is weight-absent, so each published HRVDex cross-night series moved.

## Next step

Read the CI result of the PR. If a check fails, fix it in this worktree and push one time. If main moves an HRVDex input, merge `origin/main`, rebuild, run `node tools/regen-hrvdex-goldens.mjs` and `node tools/verify-fixtures.mjs`, and push one time. Do not rebase with force.

After the merge, run `node tools/wt-done.mjs /srv/data/wt/wt-hq1-lrk` from `~/Tepna`. Remove the `node_modules` symlink first. The next unit is GB-1.

## Blockers

PR #7164 (Plover, HT-1) edits `hrvdex-render.js` and `tests/dex-tests.js`. The second PR to land merges main.

PR #7137 (PPGV) is open with `do-not-merge`. See the state head.
