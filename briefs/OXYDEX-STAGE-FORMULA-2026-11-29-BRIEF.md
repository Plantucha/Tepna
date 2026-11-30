<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

**Status:** DONE — 2026-11-30 · **Created:** 2026-11-29

# Build Brief — the oximetry stage formula for OxyDex

The owner ordered this line on 2026-11-29 ("mostly i want you to jump on ecg project staging and
then o2"). @finch handed it off the same day (board #10183) and @kestrel ruled on it and assigned it
to @magpie in board #10184. The hand-off folder is @finch's, it sits outside this repository, and
board #10183 names it. `SPEC.md` inside that folder is the source of every acceptance item below. I
verified the hashes of `SHA256SUMS`: **7 of 7 OK**.

Nothing in the folder is a recording. The model file holds fitted coefficients, and the test vector
comes from a seeded synthetic generator.

This brief follows `ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md` part for part, because the hand-off
does. It is SHORTER than that one for one reason: this line ports no code at all.

## 1. What this builds

A sleep stager for OxyDex: four stages (wake, light, deep, REM) per 30 s epoch, computed after the
night is complete, from a model FILE of schema `tepna.stage-formula/1`. Its inputs are the SpO2 and
pulse-rate series the node already builds, one value a second.

**The fitted net the page can already load stays where it is, and the formula's switch is OFF.**
This work removes no ceiling and replaces no default.

## 2. Two pull requests, in this order

- [x] **1 · The model file and its parity.** `oxy-two-pass-f4-dis-2026-11-24.json`, its hash pin,
      and the group that holds the engine on `main` against the fit's own stored posteriors.
      **No engine code and no feature code.** **This PR.**
- [x] **2 · The wiring in OxyDex,** behind a switch that is OFF by default, beside the
      loaded-weights path that exists. **Landed 2026-11-30.**

## 3. What pull request 1 delivers

### No new code, and that is the measurement

@kestrel ruled (board #10180 item 2, built in ECG PR 2) that the evaluator reads `inputs.blocks`
from the model FILE. @finch's hand-off then said the oximetry file would need no new code. That is a
cheap claim to make and an expensive one to believe, so this PR does not restate it: it runs
`stage-formula.js` **as it stands on main** over these coefficients and holds every posterior
against the fit's own.

`stage-formula.js`, `eegdex-stage-model.js` and every bundle are untouched by this PR.

### The feature columns are already on main, and now they are pinned

The hand-off states that the lab's cut of the two feature blocks differs from the declarations in
`tools/stage-lab-core.mjs` on `main` only in `export` keywords, comments, and one branch these
blocks never take. That is a claim about source text, and reading two files cannot settle it. So the
group regenerates the seeded night and runs **main's own `nightFeatures`** over it.

| what the group holds | measured |
|---|---|
| feature cells compared | **40,960** (160 epochs × 256 columns) |
| cells that differ from the committed vector | **0**, names identical and in order |
| cells the vector calls absent | **120**, matched exactly, and no other cell absent |
| posterior cells compared | **1,920** (3 cases × 160 epochs × 4 classes) |
| worst difference to the stored posterior | **4.999e-8** against the 1e-4 tolerance |
| epochs that take another stage | **0 of 480** |
| the stored rounding | 7 decimals, so 5e-8 is that rounding and not a port error |
| the refusal boundary | 67 of 135 `spo2.` columns absent scores, 68 refuses |
| columns never measured in the night | **0** — unlike the ECG file's five, and the pin holds the empty list |

The group pins the generator BEFORE the blocks run, against the vector's own `generator_check`: the
measured count and the sum of the raw SpO2 series, of the harmonised series and of the pulse series.
Without that leg a drift in the generator would read as a drift in the feature blocks, and the group
would name the wrong file.

### Three facts a reviewer would otherwise read as defects

- **The node computes a THIRD block the model file never reads.** `oxydex-stager.js` asks
  `nightFeatures` for `spo2`, `pulse` and `motion`, so the column indices of the SpO2 and pulse
  columns move. It then selects the model's inputs BY NAME, so the cells do not. The group measures
  that: the 256 columns selected out of the 466 the node computes are the committed cells, exactly.
  Pull request 2 therefore changes no block list.
- **Two ways of making a reduced night, held against each other.** The hand-off made its `no_pulse`
  and `no_spo2` cases by withholding the SIGNAL; the parity cases blank the column SPAN. If those
  differed, every reduced-night leg would be testing something the node will never hand the engine.
  The group holds both ways cell for cell.
- **A night of measured zeros must SCORE.** A 0 is a legal value in every one of these columns — an
  SpO2 slope rests there and a desaturation count is 0 on a quiet stretch. A rule that read absence
  off the value would refuse such a night, so the group asserts it scores all six epochs.

### What pull request 1 does NOT touch

No bundle, no `*-dsp.js`, no render file, no `*-app.js`, no `briefs/RESIDUE.md`. The model file
enters no bundle, so no `manifestHash` and no `computeHash` moves and no fixture owes
re-verification. Pull request 2 inlines the file, and it owes the attribution notice on the page.
The list below holds that acceptance item.

## 3b. What pull request 2 delivers

The wiring in OxyDex, behind a switch whose `off` option is the one the markup marks `selected`, in
the stager zone beside the existing "Load stager weights" control. A reader who loads the page and
touches nothing sees what they see today.

Inlining the file into `OxyDex.html` moves that bundle's `manifestHash` **and** its `computeHash`,
so every corpus-backed OxyDex fixture owes `tools/verify-fixtures.mjs` in that PR. The page also
owes the attribution notice of the six corpora at that point, as `ECGDex.html` and `EEGDex.html`
already carry theirs.

### What the page will NOT show

No deep minute count and no deep share, on any surface (hand-off §4; @kestrel's ruling of
2026-11-29, board #10184 item 3, which applies the ruling of #10152 to this line). The strip shows
where the formula places deep sleep, and the card's limits state "deep amount not validated" in
those words.

## 4. The absence rule (@kestrel's ruling, board #10184 items 1 and 2)

- An epoch with half or more of its 135 `spo2.` columns not measured is `null`, reason
  `spo2-unmeasured`.
- A night with no SpO2 block is `null`, reason `no-spo2-block`.
- A night with no pulse block is `null` too, reason `no-pulse-block`. **The ground is the input
  contract and not doubt**: an oximeter always writes both series, so a night without the pulse
  block is a broken file and no read of this fit covers that case on unseen data.

**This is the line where the oximetry node differs from the ECG node**, whose absent effort block
keeps the stages. §∅ supports both: a DISCONTINUITY refuses, reduced COVERAGE annotates — and a
required series that is wholly absent is not reduced coverage.

The engine holds none of these values: the node passes them, and
`tests/vectors/oxydex-stage-model.json` carries the ruled numbers so pull request 2 is held against
the ruling itself rather than retyping it. The order of the two night rules is part of the
declaration, because the engine takes the first rule that fires: a night without BOTH blocks reads
`no-spo2-block`, and the group pins that.

**This layer speaks NaN only.** A night without the pulse series carries NaN in columns 135 to 254
and a night without SpO2 carries NaN in columns 0 to 134 — never a 0, because a measured 0 is a
legal value in every one of these columns.

## 5. The data behind the coefficients

`fit.names` holds **six** names, and every one of them already fed a model this repository ships, so
`THIRD-PARTY.md` already carried five of their rows: three were read at the source on 2026-11-24 for
the EEG table and two on 2026-11-29 for the ECG table. The sixth name, `boas`, is the oximeter
channels of a record the EEG section already holds under two other cohort names, and this PR adds
the row that maps the name to it.

**No corpus is non-commercial, none is share-alike, and none asks for a signed agreement**, so no
licence blocks a model fitted on this data from entering a bundle. This file adds no licence to the
accepted set. The fit's TARGET is the posterior of a net fitted on these same six names and no
others, so the answer of `licensing/LICENSING-BRIEF.md` for the EEG net covers it unchanged.

**The licence table is a gate and not a paragraph.** The group derives the six names from the model
file's own `fit.names` and requires each one to reach a row of `THIRD-PARTY.md` that names its
corpus, with a control that proves the scan can fail. A re-fit that adds a seventh name reds there
until the row exists.

## 6. The lines this work does not cross

- No lab figure in any PR, commit or doc, and no third-party project name outside `THIRD-PARTY.md`.
- No networked data in a bundle. The vectors stay synthetic, and no capture byte enters a test.
- The model file is a fitted artefact: a hash pin and a provenance entry. Pull request 1 pins the
  bytes in `tests/vectors/oxydex-stage-model.json`, which both test lanes check. The provenance is
  the file's own `source` record, which names the lab file and its digest. The file enters no
  `provenance/<App>.json`: those ledgers pin BUNDLES, and a model file is data a bundle reads.

## 7. Acceptance

- [x] `SHA256SUMS` verified, 7 of 7.
- [x] The licence table is read, the set is clean, and a gate holds the six names to it.
- [x] PR 1 · the three `expected` cases agree within 1e-4 on every posterior, and give the same
      stage on every epoch. Measured: worst **4.999e-8** over **1,920** cells, and **0 epochs of
      480** with another stage.
- [x] PR 1 · the engine needed no change. `stage-formula.js` is untouched, and the group runs the
      copy on `main` over these coefficients.
- [x] PR 1 · the feature columns are main's own, measured: **40,960 of 40,960** cells identical,
      names identical and in order, and the generator proven against `generator_check` first.
- [x] PR 1 · the node's own three-block list selects the same 256 cells by name, so PR 2 changes no
      block list.
- [x] PR 1 · the model file carries a hash pin. `tests/vectors/oxydex-stage-model.json` holds the
      digest of its bytes, and both test lanes compute that digest and hold the file against it.
- [x] PR 1 · the vector pins the ruled refusals, and the group asserts both sides of the epoch
      boundary (67 scores, 68 refuses).
- [x] PR 1 · no bundle moves. This diff changes no `manifestHash`, no `computeHash` and no fixture.
- [x] PR 2 · the switch is OFF by default and the present stager stays the default. The markup
      marks the `off` option `selected`, and the renderer draws the formula section only while
      `window._oxyStageFormulaOn` is set.
- [x] PR 2 · no deep amount on any surface, and the app text states the limits of hand-off §4. The
      group scans the formula section's own source for a stage-minute or share publication, with a
      CONTROL that proves the scan reads one section and not the file.
- [x] PR 2 · `OxyDex.html` carries the attribution notice of the six corpora. The group derives the
      six names from the model file's own `fit.names` and holds each corpus string of `THIRD-PARTY.md`
      against the page.
- [x] PR 2 · every corpus-backed OxyDex fixture re-verified by `tools/verify-fixtures.mjs`. The
      compute closure moved `87abf9d60d04` → `bd7d2ef592f2`; the tool re-ran the suite over the real
      corpus and stamped **3 of 3** owing fixtures, with **16** already current.
