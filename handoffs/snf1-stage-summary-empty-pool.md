<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
# SNF-1 · a stage summary over an empty pool, and the substitution count

**Session:** Osprey · **Branch:** `claude/snf1-osp` · **Worktree:** `/srv/data/wt/wt-snf1-osp`
**Base:** `6a67bbe3d` · **Claim:** board #13658 · **Scope question:** board #13661 (to Kestrel)

## Why this unit exists

The queue handed me `node tools/residue-ids.mjs --open`. Three 2026-12-06 rows read as one family: a
stage figure published over too little signal, or over a substituted input, with the count travelling
and no reader of it.

Two of the three ask for a night-length FLOOR, and a floor is a number I must not pick. Both stagers
already carry `nEpochs`, `scored` and `refused`, and both nodes' surfaces already print
"X of N epochs scored · R refused (reason)". Nothing thresholdless remains in those two rows. Board
#10180 is the precedent that this node's thresholds are Kestrel's ruling, so #13661 asks and both rows
stay OPEN.

On the way to that answer I measured two defects that need no threshold at all.

## What this unit fixes

| file | defect | measured |
|---|---|---|
| `hypno-export.js` | `summarize()` pooled the SCORED epochs into accumulators that start at 0, so a night nothing scored read `minutes {Wake:0,Light:0,Deep:0,REM:0}`, `sleepMin: 0`, `awakenings: 0`, and `toJson` shipped them in `summary` | a 30 s ECGDex night: the beats cannot fill the ruled `ecg.` block, the night rule refuses all of one epoch, and the summary read four zeros |
| `stage-formula.js` | `stages()` published `nMeasured: 0, nInputs: 0` when the caller hands no epoch rule, and `eegdex-dsp.js:3160` hands none | the pair shipped on every epoch of every EEGDex formula night |
| `stage-formula.js` | `prepare` substitutes 0 for every absent input and hands the network the SHARE in the `miss` column, so the network saw the substitution and no reader of the posterior did | residue `2026-12-06-stage-formula-prepare-writes-zero-for-an-absent-input`, which this unit closes |

The remedies: `null` plus `reason: 'no-scored-epoch'` (the vocabulary EEGDex already uses) for the
empty pool, with `epochs` and `scored` left as numbers because both ARE measured; `null` for the
population pair of an absent rule; and `nSubstituted` of `nAll` on every formula epoch.

## Traps this unit met

- **Two different functions carry the name `stages`.** `eegdex-stage-model.js` takes the POSTERIOR third, and
  `stage-formula.js` takes the OPTS third. The `dex-tests.js` legs near line 48550 that read
  `nMeasured` belong to the first, so they do not exercise this change at all.
- **`toViewerCsv` reads `s.minutes.Wake`** one line after its own no-scored-slot refusal. The ORDER
  is what makes that read safe. A comment now says so, and the unit adds no null guard there.

## Gates

`node tests/hypno-export-tests.mjs` reads 36 of 36. Against main's module the same file reads
5 failed, 31 ok, and the control plus the anti-vacuity leg pass on BOTH sides.

## Next

1. Finish the gate chain: typecheck, lint, `build.mjs --all`, `npm run check`, `verify-fixtures.mjs`,
   the browser gates. Three bundles carry `stage-formula.js` (EEGDex, ECGDex, OxyDex) and two carry
   `hypno-export.js` (OxyDex, ECGDex), so four bundles re-bundle.
2. Restore every build output to main's bytes before the commit.
3. The PR body carries `Residue-fixed: 2026-12-06-stage-formula-prepare-writes-zero-for-an-absent-input`
   and NO line for the two stager rows.
