<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

**Status:** IN-PROGRESS — 2026-12-10 · **Created:** 2026-12-05

# Build Brief — the Klimbat stage networks in the Dexes

The owner ordered this on 2026-12-05: "Chose best stager for dexes and implement it."
@kestrel chose the models. @petrel builds them (board thread 7, claim KL-1).

Klimbat is the owner's open stage-model project. Its release `v0.1.0` holds networks that were
fitted on openly licensed sleep data only. The weights are CC BY 4.0. Each paper of the release
states the blind score of its models, and this brief repeats none of those figures: read the paper.

## The choice

| unit | Dex | input | model | state |
|---|---|---|---|---|
| KL-1 | OxyDex | 1 Hz SpO2 and pulse rate | the oximeter feature network, five members averaged | built |
| KL-2 | ECGDex | chest-strap beats | the strap feature network, five members averaged | built |
| KL-3 | EEGDex | headband EEG | the small net becomes the default, only if it is byte-equal to the Klimbat `eeg/small-net` | built |

Rejected, by @kestrel:

1. The raw-signal and raw-seconds networks. They are 270 MB to 790 MB, and a single HTML page cannot
   carry them.
2. The strap waveform networks: 15 MB for a small gain.
3. The body line (heart and oximeter together) in the Integrator. The release measured it with the
   belt heart line only. A strap and oximeter average has no blind score. This brief logs it and ships
   nothing.
4. A stager for PulseDex, PpgDex or MotionDex. No Klimbat model scores well on their inputs.

## KL-1 — OxyDex

### What shipped

- [x] `oxy-klimbat-feature-net-v0.1.0-f16.json`: the five weight files of the member
      `oximeter/feature-net` in one model file of the format `tepna-seqnet/2`. The page inlines it as a
      data block.
- [x] `tools/klimbat-seqnet-convert.mjs` writes that file. It checks the configuration and each weight
      file against the SHA-256 of the release manifest, and it refuses on a difference.
- [x] `tools/seqnet-infer.mjs` reads the format: base64 layers, half or single precision, many members.
      The forward pass did not change. The Klimbat network has the architecture of `tepna-seqnet/1`.
- [x] `oxydex-stager.js` scores a night with the network: the features of `oxydex-stage-features.js`,
      each member alone, the plain mean of the posteriors, then the largest class. No Viterbi pass,
      because the release uses none for this model.
- [x] The network is the default. The page scores each loaded night and needs no switch. The formula
      stays on its switch, which starts off. The loaded control net did not change.
- [x] Registry entry `stageNet`, grade `experimental`.
- [x] The notice: `THIRD-PARTY.md` and the page footer name the release, the licence, the paper and
      the change.

### The measurement that decided half precision

The handoff asked for half-precision storage only if a parity test passes within a stated tolerance.

- The reference is the network code of the release with the UNROUNDED 32-bit weights: each member
  scored alone, then the mean.
- The tolerance is 2e-4 on the mean posterior, and no epoch may change its stage. The release states
  the same 0.0002 for its own stored posteriors.
- Measured on 2026-12-05 over 6 synthetic tables, 2,880 epochs: the half-precision file differs by
  9.4e-5 at worst, and 0 epochs change stage. The single-precision file differs by 1.2e-7 at worst.
- The largest rounding step on one weight is 4.9e-4.
- The half-precision file is 2,900,170 bytes. The single-precision file is 5.8 MB.

Half precision ships. `tests/oxydex-stager-tests.mjs` holds 4 of the 6 tables (680 epochs) on every
run, with a control that drops one member and misses the tolerance. The other 2 tables are 960 and
1,200 epochs of the same random recipe, and I measured them once.

No table is a recording. One is the seeded synthetic night of `tests/vectors/oxydex-stage-features.json`,
two are that night with one block blanked, and the rest come from a seeded generator.

### Decisions, each open to an overrule

1. **Grade `experimental`, not `emerging`.** The blind test of the paper used clinic oximeters and
   scored the nights in padded batches. The page scores one ring night alone. The release states that
   the agreement of nights scored alone is not measured. No measurement supports this use on this
   device. **Changed by KL-4a:** release `v0.4.0` gives the agreement of its oximeter line with each
   night scored alone, so the page no longer says that this way is not measured. The grade stays
   `experimental`: a ring has no measurement, and the page carries five of the twenty networks of
   that line.
2. **No stage minutes and no stage share.** The section shows a strip and counts epochs. The deep
   amount is not validated, as for the formula.
3. **One absence policy.** `OXY_STAGE_POLICY` of the node governs the network too. The stager refuses by name a
   night without a pulse block or without an SpO2 block. An SpO2 outage longer than the rule
   refuses its epochs, and the epochs beside it keep their stage.
4. **The score is asynchronous.** The night list renders each night's detail. A score in the render
   would stop the page for about one second per night. The stager scores one member per tick and
   writes the answer into the night's slot.
5. **No automatic fallback.** When the network refuses a night, the section says why. The formula
   stays a reader's choice on its switch. **Changed by KL-4a:** the formula and its switch left the
   page. A refused night shows the reason and no other stage source.

### Open after KL-1

- [ ] The hypnogram export of OxyDex left with the control net in KL-4a, because it exported that net
      only. An export of the built-in network is open, and it needs a ruling first: a file with one
      stage per epoch lets a reader count deep minutes, and decision 2 publishes none.
- [x] A read measured the agreement of nights scored alone, for the five networks of the page, on
      2026-12-26. On 994 nights of Challenge 2018 the pooled four-class kappa is 0.4719 alone and
      0.4746 in batches. The difference is −0.0027 (−0.0036 to −0.0017). This is not a blind test,
      the pulse comes from ECG beats, and the read starts from stored feature tables. The grade stays
      `experimental`. Result: `pre-statements/2026-12-26-oxydex-solo-nights.result.md`.
- [x] The same networks ran on PSG-Audio on 2026-12-27, from an oximeter pulse and through the road of
      the page. The pooled kappa is 0.3024 (0.2792 to 0.3244) over 284 nights. No fit of a released
      network used this set, and a search found no earlier stage score on it. But earlier work read its
      labels, so it is not the first read of the set. The grade stays `experimental`. Result:
      `pre-statements/2026-12-27-oxydex-psga-read.result.md`.

## KL-2 — ECGDex

### What shipped

- [x] Confirm by name that the columns of `ecgdex-stage-features.js` are the inputs of the strap
      feature network. The network reads 261 inputs: the 155 columns of the block `ecg-hrv`, the 105
      columns of the block `ecg-delta`, and the time of night. The names and their order equal the
      first 261 names that the node makes: 0 differences. A test holds that on every run.
- [x] Convert the five weight files with `tools/klimbat-seqnet-convert.mjs` and run the same parity
      test. The file is `ecg-klimbat-feature-net-v0.1.0-f16.json`.
- [x] Wire the network after EZ-1. `ecgdex-stager.js` scores a night, and the page shows the answer in
      a card of its own.
- [x] Registry entry `stageNet`, grade `experimental`.
- [x] The notice: `THIRD-PARTY.md` and the page footer name the release, the licence, the paper and
      the change.

### The parity measurement

- The reference is the network code of the release with the UNROUNDED 32-bit weights: each member
  scored alone, then the mean.
- The tolerance is 2e-4 on the mean posterior, and no epoch may change its stage.
- Measured on 2026-12-05 over 4 synthetic tables, 680 epochs: the half-precision file differs by
  1.05e-4 at worst, and 0 epochs change stage. The single-precision file differs by 1.45e-7 at worst.
- The half-precision file is 2,905,001 bytes.

Half precision ships. `tests/ecgdex-stager-tests.mjs` holds the 4 tables on every run, with a control
that drops one member and misses the tolerance.

No table is a recording. One is the seeded synthetic night of `tests/vectors/ecgdex-stage-features.json`,
two are that night with one block blanked, and one comes from a seeded generator.

### Decisions, each open to an overrule

1. **A third series, and not a replacement.** The rule stager stays the answer of the node, with its
   minutes. The formula stays on its switch. The network has a card of its own and needs no switch.
   Rejected: the network as the answer of the node. Its use on a strap has no measurement.
2. **Grade `experimental`.** The published strap line is the feature networks averaged with the
   waveform networks, and this page carries the feature networks only. The paper tested on
   sleep-laboratory leads and scored the nights in padded batches. The page scores one strap night
   alone.
3. **No stage minutes and no stage share.** The card shows a strip and counts epochs.
4. **One absence policy.** `ECG_STAGE_POLICY` of the node governs the network too. The app hands it to
   the stager.
5. **The score is asynchronous.** The stager scores one member per tick. The card writes a late
   answer only for the night that is still on screen.
6. **The stager repeats two functions of `oxydex-stager.js`.** `parseNet` and `tensoriseByNames` are
   the same arithmetic in both files. Rejected: one shared module now. It would move the identity of
   the OxyDex bundle while other OxyDex units are open.

### Open after KL-2

- [x] Move `parseNet` and `tensoriseByNames` into one shared module that both stagers load. They are
      `parseStageNet` and `tensoriseByNames` in `tools/seqnet-infer.mjs` (Kestrel #21469, decision #21488).
- [x] The hypnogram export of ECGDex does not carry the built-in network.
      **DONE in #7609 (KL-4c-2), checked 2026-12-26 (Plover).** The `hypnoExport` action of `ecgdex-app.js`
      writes the 30 s epochs of the stage network, as JSON or as CSV. An epoch with no score is empty.
- [ ] The network alone has no blind score on the current fit, and no score on a strap.

## KL-3 — EEGDex

- [x] Compare `eeg-stage-net-p88-2026-11-28.json` with the Klimbat `eeg/small-net`. The default moves
      only if the weights are byte-equal.
- [x] State in `briefs/EEGDEX-STAGE-DEFAULT-2026-11-26-BRIEF.md` why the default moves.

### The comparison, measured on 2026-12-05

- 32 tensors on each side, and every shape is equal.
- The 76 standardisation numbers are bit-equal.
- 13,956 of 13,956 weights equal the release weight written with 6 significant digits. The file
  declares that rounding.
- 437 of the weights are bit-equal as stored, so the two files are not byte-equal.

`tests/vectors/eegdex-klimbat-small-net.json` holds the record, and a test binds it to the digest of
the net file.

### Decisions, each open to an overrule

1. **The condition reads "the same weights", and it is met.** The net of the page is the release
   network at its declared rounding. Rejected: a literal read. It needs the unrounded weights in the
   page, 287 kB against 140 kB, for no measured gain. Board #13222 holds the decision.
2. **The net file did not change.** The page and `THIRD-PARTY.md` name the release beside it.
3. **The grade stays `experimental`.** No read judged either model on a headband night of this node.
4. **The fixtures still score with the formula.** Each fixture names the model that scored it.

## KL-4 — one stager per Dex, at the last release

The owner ordered this on 2026-12-10: implement the last Klimbat release in the Dexes, remove each
obsolete stager, and keep the one that suits the task best. @finch builds it, one pull request per
Dex (board entry #14561).

| unit | Dex | stays | goes | state |
|---|---|---|---|---|
| KL-4a | OxyDex | the oximeter feature network | the fitted stage formula with its switch, and the control net that a reader loaded | built |
| KL-4b-1 | EEGDex, the page | the small net | the engine switch, the inlined formula block, and a dropped formula file | built |
| KL-4b-2 | EEGDex, the engine | the small net | the formula path of the DSP, the base model, the two-pass formula, their tests and tools | built |
| KL-4c-1 | ECGDex, the fitted models | the strap feature network at release v0.4.0 | the fitted stage formula, its two model files, its card and its tests | built |
| KL-4c-2 | ECGDex, the rule stager | the strap feature network, now the stage answer of the node | the rule stager, the second card with its queue, and the wrist agreement tool | built |
| KL-4d-1 | the Integrator and OverDex, two fusion findings | a grade that each finding takes from the weaker of its two inputs | the wording of the rule stager in two cites, two method lines and two head comments | built |
| KL-4d-2 | the Integrator, OverDex and the Data Unifier, an ECG night with no stage answer | a line that names the record, the reason and the remedy | nothing | built |
| KL-5a | the sleep card of ECGDex, and the sleep and wake flag of the Integrator and OverDex | the top line of the card is the name alone; the flag reads `heuristic` | the note in the top line of the card | built |

### What the last release changes

The last release is `v0.4.0`. Its manifest states the same SHA-256 for each of the 110 weight files as
the manifest of `v0.1.0`: 110 of 110 equal, measured on 2026-12-10. So no weight changes, and the
parity measurements of KL-1 and KL-2 stand. What changes is the release that each model file and each
notice names.

- `tools/klimbat-seqnet-convert.mjs` takes a required flag `--release`, and writes it to
  `source.release`. It refuses a value that is not of the form `v1.2.3`.
- A model file is made again from the weight files of the release. It differs from the earlier file
  in `id` and in `source.release` only.

### KL-4a — what shipped

- [x] `oxy-klimbat-feature-net-v0.4.0-f16.json`, 2,900,170 bytes, replaces the `v0.1.0` file. The
      members are equal to those of the earlier file.
- [x] `oxydex-stager.js` holds the network only. The control net, the formula wiring, the hypnogram
      of the control net and their exports left. The strip helper is `stageStripSvg`.
- [x] The page has no stage switch and no input for a weights file. It loads no formula evaluator and
      no formula model block.
- [x] The renderer draws one stage section. The registry holds one stage series, `stageNet`.
- [x] `oxy-two-pass-f4-dis-2026-11-24.json` and `tests/vectors/oxydex-stage-model.json` left the
      repository.
- [x] `tests/oxydex-stager-tests.mjs` keeps the legs of the series contract and of the network, 70
      checks. The group `OxyDex built-in stage network wiring` of `tests/dex-tests.js` holds that the
      page has one stage source, with a control, and it now carries the corpus notice legs that the
      formula group held.
- [x] `THIRD-PARTY.md` names the network file as the model of the oximetry line, the release `v0.4.0`,
      and version 5 of the paper.

### Decisions of KL-4a, each open to an overrule

1. **The network stays and the formula goes.** The brief of 2026-12-05 made the network the default,
   and the formula stayed as a reader's choice. One stager per Dex leaves the default.
2. **The control net goes.** It needed a weights file that this repository never shipped.
3. **The hypnogram export of OxyDex goes with the control net.** It exported that net only. See the
   open item of KL-1.
4. **`OXY_STAGE_POLICY` stays.** The ruling behind it is about the inputs and not about the engine.
5. **`stage-formula.js` stays in the repository.** Other Dexes load it until KL-4b and KL-4c.
6. **The reference of the parity vector stays as written.** The reference posteriors came from the
   network code of release `v0.1.0`, and the weights are the same bytes.

### KL-4b — why two pull requests

The net is not separable from the modules of the formula, measured on 2026-12-10:

- `eegdex-stage-net.js` calls `prepare`, `stages` and `rows` of `eegdex-stage-model.js`.
- 27 groups of `tests/dex-tests.js` name the formula.
- 4 tools read a formula file.

So KL-4b-1 changes what a reader meets, and KL-4b-2 changes the engine. Rejected: one pull request
for both, because it is too wide to review and the goldens move in it. Rejected: the page only,
because the formula would stay in the engine.

### KL-4b-1 — what shipped

- [x] `EEGDex.src.html` has no engine control and no formula model block. The note says that one
      fitted model ships in the page, and it names release `v0.4.0`.
- [x] `eegdex-app.js` holds one built-in model. A dropped net file still wins for its night. The page
      refuses a dropped file of the formula schema by name, and the refusal says that the formula left.
- [x] The net file did not change. The manifest of release `v0.4.0` states the same SHA-256 for the
      weight file of `eeg/small-net` as the manifest of `v0.1.0`.
- [x] `THIRD-PARTY.md` and the citation ledger name release `v0.4.0` and version 5 of the paper.
- [x] Tests: the page has no engine control and no formula block, with a control that the scan finds
      the block of the net. The app harness holds the refusal of a formula file.

### KL-4b-2 — what shipped

- [x] `eegdex-dsp.js` holds one stage path. `formulaStages` left it, and `stageSeries` refuses a
      file of the formula schema by name.
- [x] `eegdex-stage-model.js` evaluates no model. It keeps the prepared input and the refusal rule,
      because the evaluator of the net calls them.
- [x] The two formula model files and their test vector left the repository. The two parity groups
      of the formula left the suite.
- [x] `stage-formula.js` stays. ECGDex reads it until KL-4c, and `eegdex-stage-model.js` delegates
      the prepared input to it.
- [x] The two EEGDex fixtures score with the net. The regen tool and the selftest read the net.

### KL-4b-2 — measured, and what follows

The net refuses each import under 160 epochs, because it reads the night in both directions. The
one-pass formula had no such floor.

- The built-in synthetic holds 60 epochs. The net refuses all 60 with the reason `stage-net-refused`.
- The overnight simulator at 5400 s holds 180 epochs, and the net scores it.

Decisions (board #14593):

1. The two short fixtures score again with the net. They hold what the page does with a short
   recording: each epoch null, with the named reason. Rejected: a longer committed input, which is a
   new 2 MB input for no new evidence. Rejected: the formula in the engine for the tests only,
   because the obsolete stager then stays in the code.
2. Each assertion that needs a staged night moved to the overnight simulator at 5400 s.
3. One leg of the simulator group changed its claim. It held that the fit beats the best constant
   answer against the plan of the simulator. The net does not: it agrees on 152 of 356 scored
   epochs, and the best constant answer agrees on 0.615 of them. The simulator writes closed-form
   spectra and not sleep, so this is no accuracy figure in either direction. The leg now pins the
   count as a fixture of the wiring, and the leg that needs two recovered classes stays.

### Open after KL-4b-2

- [ ] The page stages no recording under 80 minutes since KL-4b-1. The owner knows. A stager for a
      short recording is a new unit, and no unit of this brief holds it.
- [ ] `EEGDex.src.html` still loads `stage-formula.js`. It leaves that page when the prepared input
      has a home outside the formula engine. KL-4c decides that for ECGDex first.

### KL-4c-1 — what shipped

- [x] The fitted stage formula left ECGDex: the card with its switch, the model block, the app code
      and `ecgFormulaStages` in the DSP.
- [x] The two formula model files left the repository. The parity group and the wiring group of the
      formula left the suite.
- [x] The built-in network file names release v0.4.0. The weights did not change: the converted
      file differs from the v0.1.0 file in the id and the release tag only.
- [x] ECGDex loads `stage-formula.js` no more. The file stays, because `eegdex-stage-model.js`
      delegates the prepared input to it.
- [x] The corpus notice of the page names the twelve corpora of the network. The apnoea cohort of
      one record left the notice, because only the formula read it.
- [x] The refusal policy stays in the DSP, and the network takes it from there.

### Open after KL-4c-1

- [x] KL-4c-2 is built (below). Before it, the rule stager `stageSleep` was the answer of the node,
      and the network published a strip and no stage amount.
- [ ] `ECGDSP.strapEffort` has no reader on the page now, because the network reads the beat block
      alone. A later unit decides if the chest effort series stays.

### KL-4c-2 — what shipped

The proposal is board entry #14617. The design changed after a count of the readers (decision
#14624), and @kestrel amended the stage minutes (#14625).

- [x] The rule stager `stageSleep` and its gate helper left `ecgdex-dsp.js`. The built-in network
      is the stage answer of ECGDex.
- [x] The analysis asks the stager of its own realm at the call: `ECGDexStager.stageNight`. A realm
      with no stager publishes no stage and gives the reason in `stagesReason`. So the weight file
      of 2.9 MB enters ECGDex only.
- [x] The 30 s answer of the network is on the result as `stageNet`. The 5 min series `stages` comes
      from it by one stated majority rule, `ECG_STAGE_GRID_RULE`. The stage events, the motion
      consensus and each reader of `sleepStages` keep their grid.
- [x] The stage minutes are Wake, REM and NREM. The keys `Light` and `Deep` stay and hold null. The
      owner ruled on 2026-11-29 that the deep amount of the network is not validated.
- [x] The page has one stage card. The second card and its queue left. The strip shows the 30 s
      epochs, three chips show the minutes, and the hypnogram export carries the 30 s epochs.
- [x] In the registry, `deepMin` and `lightMin` left and `nremMin` came. The stage minute entries
      carry the `experimental` grade of the network series.
- [x] HRVDex reads the three-number stage block for the span of a row.
- [x] Each tool realm that needs a stage builds the stager from the file with `makeStageNight`: the
      two fixture generators, `nsrr-stage-validate.mjs`, the test runner and the browser suite.
- [x] `tools/wrist-stage-agreement.mjs` left with its verdict row. It ran the rule stager only. Its
      study is done, and its brief holds the result.
- [x] `ECGDex Reference.html` describes the network and the one count for light and deep sleep.

### KL-4c-2 — what a reader loses, by name

1. **The Integrator gets no deep share from the ECG leg.** `deepFraction` is null for an ECGDex
   night. The REM share stays.
2. **OverDex, the Data Unifier and the cohort worker hold no ECG stage.** They run the ECGDex engine
   in a realm with no stager, so the stage minutes are null and `stagesReason` gives the reason.
   Rejected: the weight file in each of those bundles.
3. **The synthetic-night bars of the rule stager left the suite.** The agreement bar of the motion
   consensus and the two recall legs of planted REM held the rule stager on a seeded synthetic
   night. The network was not fitted to read that night, so a bar on it holds the generator and
   not the node. `tests/ecgdex-stager-tests.mjs` holds the network against the posteriors of the
   release.
4. **The ECGDex groups of the suite run longer.** Each long synthetic night now runs five network
   members.

### Open after KL-4c-2

- [x] `integrator-render.js` and `overdex-app.js` graded `staging_disagreement` as `heuristic` and
      cited `deepMin` and `remMin` of ECGDex for that. KL-4d-1 read that tier again (below).
- [ ] A later unit decides if the cohort worker, OverDex and the Data Unifier load the stager.
- [x] The head comment of `hypno-export.js` named the rule set of ECGDex. KL-4d-1 changed it.

### KL-4d-1 — what shipped

Two fusion findings have no grade of their own. Each takes the weaker grade of the two node
metrics that it compares. Both entries are from the time when the rule stager of ECGDex graded
its stage minutes `heuristic`.

| finding | inputs and their grades | grade before | grade now |
|---|---|---|---|
| `staging_disagreement` | ECGDex `remMin` (`experimental`), OxyDex `remProxy` (`heuristic`) | `heuristic` | `heuristic` |
| `sleep_wake_unreconciled` | OxyDex `sleepEff` (`emerging`), ECGDex `wakeMin` (`experimental`) | `heuristic` | `experimental` |

- [x] `staging_disagreement` keeps its grade, because the oximetry REM estimate is the weaker input. Its
      cite named `deepMin`, which ECGDex does not have. The cite now names the two inputs and
      their grades.
- [x] `sleep_wake_unreconciled` moves to `experimental`. The entry said that it follows a node
      that grades again, and ECGDex graded again in KL-4c-2.
- [x] OverDex carries the same two entries, word for word.
- [x] The two method lines of the ECGDex leg in `integrator-dsp.js` name the stage network. They
      named the method of the rule stager.
- [x] The head comments of `hypno-export.js` and `ecgdex-dsp.js` name the stage network.
- [x] New test legs read `ECG_REGISTRY` and `OXY_REGISTRY` and calculate the grade that each
      finding must have. A node that grades again turns the legs red until the entry follows.

### Open after KL-4d-1

- [x] The Data Unifier, OverDex and the cohort worker run `ecgdex-dsp.js` with no stager in the
      realm. An ECG night that those pages score has no stage answer, so the two findings above
      get no ECGDex leg there. KL-4d-2 decides which of the three load the stager.

### KL-4d-2 — what shipped

Decision: OverDex and the Data Unifier do not load the stage network. The model file is 2.9 MB.
It would add about 60 % to the OverDex page and about 75 % to the Data Unifier page. The ECGDex
page holds the network, and its export carries the stage answer to the Integrator. Rejected: load
the network in the two pages.

The cohort worker needs no change. Its ECG lane scores one window of about 9 minutes, and
`ecgdex-dsp.js` gives a stage answer for a long recording only.

- [x] The ECGDex leg of `integrator-dsp.js` keeps `sleep.stagesReason` as `stagingAbsentReason`
      when a record has no stage answer.
- [x] The fusion result lists those records in `window.nodesStagingAbsent`, each with its reason.
      The list is always there. An empty list means that no record gave such a reason. The export
      projection carries the list.
- [x] An entry whose reason is the absent stager module also carries a remedy: open the recording
      on the ECGDex page.
- [x] OverDex prints one line for each entry on each night: the record, the reason and the remedy.
      The Integrator prints the same line when the records share a window.
- [x] The one-line ECG summary of `signal-orchestrate.js` names the reason. OverDex and the Data
      Unifier show that line.
- [x] OverDex escapes that summary line before it prints it.

### Open after KL-4d-2

- No item is open from this unit.

## KL-5a — two rulings of the owner (2026-12-11)

The owner gave two answers on 2026-12-11. This unit applies them.

- [x] The top line of the sleep card of ECGDex is the name alone. The note beside it named the
      model, the release and the epoch length. The block that opens on hover or focus holds those
      three items, and the notice at the foot of the page names the network.
- [x] `sleep_wake_unreconciled` reads `heuristic` again in the Integrator and in OverDex. KL-4d-1
      set it to `experimental`, the weaker grade of its two inputs. The owner ruled that the flag
      measures nothing: it says only that two numbers on two clocks were not compared.
- [x] A test holds the ruled grade. A second test holds that the ruled grade is never stronger
      than the weaker input, so a node that grades down later reds the entry.
- [x] `staging_disagreement` does not change. It takes the weaker grade of its two inputs.

## Inputs of the next EEG fit (2026-12-20)

No plan for a new fit exists. These items wait for the next fit of the EEGDex network (board #17766).

- [ ] `eeg.ev.alpha` divides by the seconds that had a spectrum, not by a flat 30.
- [ ] `eeg.ev.arousal` is absent where nothing tested the 10 s lead-in. The design today puts a 0
      for an absent value, so only the share of absent inputs tells the two cases apart.
      PR #8295 holds the count for both columns: they change 0.03 % of the staged training epochs.
- [ ] The data preparation blanks a sample only at a limit that the samples keep. The preparation
      of the present fit blanked each sample near or past the range of the file header.

**Why the third item matters.** Every `ucddb` header declares the digital range -2048 to 2047. The
samples run to about -13,000 and +13,000. Of the 7,103,348 blanked samples, 7,087,507 (99.8 %) lie
past the declared range. No night stays at its own extreme value: each extreme occurs once.
These samples are signal and not clipped samples.

In `capslpdb`, 29,097,486 of 29,265,614 blanked
samples (99.4 %) lie past the declared range. A few of its records also stay at their own extreme
value, so the new rule must still find a true limit.

| `ucddb`, 25 nights | epochs | epochs with a stage |
|---|---|---|
| the preparation of the present fit | 20,789 | 7,968 |
| the same signal with no blanked sample | 20,789 | 20,690 |
| the page before #8191 | 20,793 | 7,140 |
| the page since #8191 | 20,793 | 20,680 |

**What the present network trained on.** Only 38 % of the `ucddb` epochs (7,968 of 20,789) held at
least half of their inputs. For `capslpdb` it was 88 % (96,781 of 110,087). The blanking rule above
is the main cause in `ucddb`. The fit did not drop the other epochs. Its loss reads each epoch with a label, so there
the network learned from inputs that were mostly absent.

**Before the next fit,** `prep72.py` and `prep72b.py` of the stage lab need the rule of #8191. They keep
the old rule until then, because they are the record of the present network (board #17775). The
public copies `loader/prep/eeg.py` and `loader/prep/eeg_central.py` of Klimbat agree with the
released weights, so that code stays too.

The page has the right rule since #8191 (`railRangeOf` in `eegdex-dsp.js`), and its answer here is the
same network on the same files. This count opened no label, so it states no accuracy.

## Rules for all three units

1. Four classes: wake, light, deep, REM. `light` is not N1 or N2.
2. A grade comes from a measurement on the device the Dex reads, and it is never above `emerging`.
3. The page inlines each model file, so `manifestHash` and `computeHash` of the Dex move. The walker
   commits the bundle.
4. No per-night value of a recording enters a model file, a test vector or a PR.
