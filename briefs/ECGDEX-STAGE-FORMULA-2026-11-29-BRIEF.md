<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

**Status:** IN-PROGRESS — 2026-11-29 · **Created:** 2026-11-29

# Build Brief — the ECG stage formula for ECGDex

The owner ordered this line on 2026-11-29 ("jump on ECG staging, then oximetry"). @finch handed it
off the same day and @kestrel assigned it to @magpie in board #10180. The hand-off folder is
@finch's, it sits outside this repository, and board #10177 names it. `SPEC.md` inside that folder
is the source of every acceptance item below. I verified the hashes of `SHA256SUMS`: **8 of 8 OK**.

Nothing in the folder is a recording. The model file holds fitted coefficients, and the test vector
comes from a seeded synthetic generator.

This brief follows `EEGDEX-STAGE-FORMULA-2026-11-24-BRIEF.md` part for part, because the hand-off
does.

## 1. What this builds

A sleep stager for ECGDex: four stages (wake, light, deep, REM) per 30 s epoch, computed after the
night is complete, from a model FILE of schema `tepna.stage-formula/1`. Inputs are the beat series
the node already makes, and a chest effort series when the device gives one. The code knows the
block kinds and the pass kinds; the numbers live in the file.

**The present rule stager stays the default, and the switch is OFF.** This work does not remove that
ceiling, and `ecgdex-dsp.js` keeps its own header statement of it.

## 2. Three pull requests, in this order

- [x] **1 · The feature blocks.** `ecgdex-stage-features.js`: a beat series and an effort series in,
      357 columns per 30 s epoch out. Parity against `tests/vectors/ecgdex-stage-features.json`
      field `features`. **This PR.**
- [x] **2 · The evaluator and the model file.** The model file of schema `tepna.stage-formula/1` in,
      posteriors out. **This PR.** Two things are new and both are data-driven, so the oximetry file needs no
      further code: `inputs.blocks` (a list of `{ prefix, first, count }`) and the design block
      `inputs`. A model file without `inputs.blocks` keeps the fixed block of 35, so the EEG model
      file and its fixtures stay byte-identical (@kestrel's ruling, board #10180 item 2).
- [ ] **3 · The wiring in ECGDex,** behind a switch that is OFF by default.

## 3. What pull request 1 delivers

`ecgdex-stage-features.js` is a port of the code that FIT the coefficients. It invents nothing, and
its own header says why a change to any constant there is a silent error rather than a failing test.

The parity group `ECGDex stage formula — the 357 feature columns match the fit, cell for cell` holds
the port to the fitting code's own output over a seeded synthetic night:

| what the group holds | measured |
|---|---|
| cells compared | 57,120 (160 epochs × 357 columns) |
| finite cells, worst relative difference | 55,506 cells, **4.965e-9** (floor 1e-6) |
| cells the fit calls absent, matched exactly | **1,614**, and no other cell absent |
| the five never-measured coupling columns | 341 to 345, **0 of 800 cells measured** |
| an R amplitude multiplied by 3.7 | the same row, **exactly** |
| an effort series multiplied by 3.7 | the same row, worst **2.203e-4** |

The test group carries its own copy of the generator, and it proves that copy against the
vector's own `generator_check` **before** the blocks run: 4,915 beats, 4,797 usable, 120,000 effort
samples of which 117,500 measured, and the sums of all four beat series. Without that leg a drift in
the generator would read as a drift in the blocks, and the group would name the wrong file.

### Two facts a reviewer would otherwise read as defects

- **Five columns are never measured, on purpose.** `resp.coh.nn@300s` and its four context columns
  (341 to 345) are absent on every night. The fit's effort cache was built WITHOUT the beat series,
  so that coupling column was absent on every night behind the coefficients, and
  `ecgLineInputs` reproduces it by handing the effort block no beats. Computing the coupling would
  feed the formula a value it never saw.
- **`time_of_night` appears twice, at 260 and at 356.** That is how the fit read two caches side by
  side, and the model holds a coefficient for each. A port that dropped the duplicate would shift
  every column after it.

### The effort series of a chest strap is NOT in this PR

The hand-off carries `strap-effort.excerpt.mjs`, which is how the lab made an effort series from a
3-axis accelerometer. It belongs with the node wiring that builds a device series, so it lands in
pull request 3. Nothing in pull request 1 reads it, and the parity vector's effort series is
synthetic, so this PR leaves it out rather than landing code no test here exercises.

## 3b. What pull request 2 delivers

`stage-formula.js` — the engine of a model file of this schema, under a name no node owns — and
`ecg-two-pass-f4-lab-2026-11-24.json`, the fitted coefficients. The engine reads `inputs.blocks`
from the file and holds one new design kind, `inputs`. A file with no `inputs.blocks` keeps the
fixed block of 35 (@kestrel, board #10180 item 2).

| what the new group holds | measured |
|---|---|
| posterior cells compared, over three cases | 1,920 (3 × 160 epochs × 4 classes) |
| worst difference to the fit's stored posterior | **4.998e-8** against the 1e-4 tolerance |
| epochs whose stage differs from the stored one | **0 of 480** |
| `prepare`, `pfeat55` and `softmax` against `EEGSTAGE`'s own copies | 5,529 cells, **0 differ** |
| the five never-measured columns, every epoch of the night | **absent in all 160** |
| the refusal boundary | 77 of 155 beat columns absent scores, 78 refuses |

**Why the engine carries no node name.** `eegdex-stage-model.js` is the first evaluator of this
schema. It holds four design kinds shaped around 35 EEG inputs, and the ECG model uses none of
them. The ECG model needs the block-driven `prepare`, the `inputs` kind, and two parts of the EEG
file unchanged. So the generic parts live in a file no node owns, and the later EEG delegation needs
no rename and no third file.

**The cost, declared.** Until that delegation lands, `prepare`, `pfeat55` and `softmax` exist
twice. Neither copy can drift in silence: each model's committed vector pins its own copy, and
the new group holds the two copies against each other cell for cell. A delegation in this PR would
move EEGDex's `manifestHash` AND its `computeHash`, so every corpus-backed EEGDex fixture would owe
re-verification in the same diff as a new port (board decision #10200).

**The refusals are the node's policy and not the fit's.** @kestrel ruled (board #10180 item 1): an
epoch is `null` with the reason `ecg-unmeasured` at half or more of its 155 `ecg.` columns
unmeasured; a night with no beat block is `null` with the reason `no-beat-block`; an absent effort
block keeps the stages. The engine takes those values as an argument and holds none of them, so the
oximetry line passes its own. `tests/vectors/ecgdex-stage-model.json` carries the ruled values, and
the node of pull request 3 is held against the same numbers.

## 4. The absence rule (@kestrel's ruling, board #10180 item 1)

- An epoch with half or more of its 155 `ecg.` columns not measured is `null`, reason
  `ecg-unmeasured`.
- A night with no beat block is `null`, reason `no-beat-block`.
- An absent effort block KEEPS the stages: that is a device without the signal, and the formula was
  fitted with such nights. The node shows "no breathing series" beside that hypnogram.

§∅ supports the split: a DISCONTINUITY refuses, reduced COVERAGE annotates. The rule lives in the
evaluator and the node, so pull requests 2 and 3 carry it. **This layer speaks NaN only**: a night
without beats carries NaN in columns 0 to 259 and a night without the effort series carries NaN in
columns 261 to 355 — never a 0, because a measured 0 is a legal value in every one of these columns.

## 5. The data behind the coefficients

The 13 names of `fit.names` reach 12 corpora. I read 6 licences at the source on 2026-11-29 and the
other 7 on 2026-11-24 for the EEG table. **No corpus is non-commercial, none is share-alike, and
none asks for a signed agreement**, so no licence blocks a model fitted on this data from entering a
bundle. MIT joins the accepted set. `THIRD-PARTY.md` carries the rows, board #10181 carries the
verdict, and @kestrel accepted it in board #10182.

## 6. Conditions that bind all three PRs (hand-off §4)

- No lab figure in a PR, a commit or a doc.
- **No deep amount on any surface** — no minutes, no share — with the text "deep amount not
  validated" (@kestrel's ruling of 2026-11-29, board #10180 item 3). The hypnogram may place deep
  sleep. This binds pull request 3.
- The limits to state in the app text: fitted on sleep-lab ECG leads and sleep-lab breathing belts
  of open corpora; a strap's accelerometer effort series is the same kind of signal but has no
  scored validation; a heart signal separates the stages less well than an EEG; it scores after the
  night; a research aid, not a diagnosis. This binds pull request 3.
- No third-party project names in code, tests or text. `THIRD-PARTY.md` names the corpora, and no
  other file does. The cut source carried one such name in a comment, and this port does not.
- The vectors stay synthetic, and no capture byte enters a test.
- The model file is a fitted artefact: a hash pin and a provenance entry. Pull request 2 pins the
  bytes in `tests/vectors/ecgdex-stage-model.json`, which both test lanes check. The provenance is
  the file's own `source` record, which names the lab file and its digest. The file enters no
  `provenance/<App>.json`: those ledgers pin BUNDLES, and a model file is data a bundle reads.

## 7. Acceptance

- [x] `SHA256SUMS` verified, 8 of 8.
- [x] The licence table is read at the source and the set is clean.
- [x] PR 1 · all 57,120 cells of the committed vector reproduced, absence included.
- [x] PR 1 · the generator copy proven against `generator_check` before the blocks run.
- [x] PR 1 · the module sits in BOTH test lanes: the lane that reads its text, and the lane that
      runs it.
- [x] PR 2 · the three `expected` cases agree within 1e-4 on every posterior, and give the same
      stage on every epoch. Measured: worst 4.998e-8 over 1,920 cells, and 0 epochs of 480 with
      another stage.
- [x] PR 2 · the EEG model file and its fixtures stay byte-identical. PR 2 does not touch
      `eegdex-stage-model.js`, the two EEG model files or any bundle, so no EEG byte moves.
- [x] PR 2 · the model file carries a hash pin. `tests/vectors/ecgdex-stage-model.json` holds the
      digest of its bytes, and both test lanes compute that digest and hold the file against it.
- [ ] PR 3 · the switch is OFF by default and the rule stager stays the default.
- [ ] PR 3 · no deep amount on any surface, and the app text states the limits.
