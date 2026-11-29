<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

**Status:** DONE — 2026-11-28 · **Created:** 2026-11-28

# Build Brief — the p88 EEG stage net for EEGDex (the second model)

@finch handed the model over in board #9675, and @kestrel assigned the port to @magpie in board
#9676. The claim is `eegdex-stage-net`. The six steps of #9676 are the acceptance items of §7 below.
The hand-off folder is @finch's, it sits outside this repository, and board #9679 names it.

The formula of `briefs/EEGDEX-STAGE-FORMULA-2026-11-24-BRIEF.md` stays. This brief adds a SECOND
model beside it, and a reader chooses between the two. Nothing here removes the formula, moves the
default, or touches the heart-signal rule.

Nothing in the hand-off folder is a recording. The model file holds fitted numbers, and a seeded
synthetic generator makes the test vectors.

## 1. What this builds

A second sleep stager for one EEG derivation, from a model FILE of schema `tepna.stage-net/1`. The
code knows the shape of the net and the rule of use; the numbers live in the file. The model is
three small two-direction gated recurrent nets: 38 inputs per 30 s epoch, hidden 14, a linear head,
4,652 parameters each, and the seeds 1, 2 and 3. The classes are wake, light, deep and REM.

The 38 inputs are the 35 columns of block `eeg`, then `time_of_night`, `miss` and `present`. That is
the SAME block the formula reads, and `eegdex-stage-features.js` already computes it. So the port
adds an evaluator, and it adds no feature code.

The net stages a whole night after the night ends, because it runs in two directions. The formula's
second pass has the same property, so the surface needs no new rule for it.

## 2. What is already verified, and with what number

- **The model file is the one @finch named.** `~/stagetest/lab-cache/p88-net-F6g-mix.pt`, 65,075
  bytes, sha256 `e88c37c57400bbe10d2ce12e37217a146d6f4045ccd05f5ea1d2b257999382e4`. The hash on disk
  equals the hash of board #9675, character for character.
- **The three hand-off files match their own `HASHES.txt`:** 3 of 3 OK, on the first 16 characters of
  the sha256 of each file (`p88-net-weights.json` `b287347a9b973237`, `p88-net-fixture.json`
  `1c537d97b8fa4112`, `p88-net-F6g-mix.json` `89fa45f627723879`).
- **The weights file names the source model by the same hash**, in its `source_model_sha256` field.
- **The file declares 14 fit names, and they are the 14 of the licence table:** `hmc`, `anphy`,
  `surrey`, `isleeps2`, `boashb`, `boaspsg`, `anphy.ff`, `boashb.ff`, `boaspsg.ff`, `boashb.fm2`,
  `isleeps`, `isleeps2.c`, `ucddb`, `capslpdb`. The formula's two model files declare the same 14.

## 3. The rule of use, reproduced from the JSON files alone

Standardise each of the 38 inputs with the `mu` and the `sd` of the model file. Run each net over the
whole night in both directions. Take the posterior as the mean over the three nets of
`softmax(linear([forward_h, backward_h]))`. Take the stage as the largest class.

A plain-code reference of that rule, written for this brief from the two JSON files and from nothing
else, reproduces the synthetic fixture:

| weights read at | epochs | largest absolute posterior difference | mean | the stage agrees on | inlined bytes |
|---|---|---|---|---|---|
| full precision | 240 | **4.999e-08** | 2.461e-08 | 240 of 240 | 286,048 |
| 7 significant digits | 240 | 1.116e-07 | 2.735e-08 | 240 of 240 | 152,712 |
| **6 significant digits** | 240 | **6.764e-07** | 9.341e-08 | 240 of 240 | **138,661** |
| 5 significant digits | 240 | 6.684e-06 | 9.170e-07 | 240 of 240 | 124,663 |

The tolerance the fixture states is 1e-4 absolute on the posterior. Every row above sits inside it.
The full-precision row also reproduces @finch's own figure of 5.00e-08 for the same check, from an
independent implementation, so §3 states the rule that the fit itself used.

The population is 240 SYNTHETIC epochs of one seed. It is a known-answer check of the arithmetic,
and it is not a measurement of the model on a recording. This brief claims no accuracy for the net.

## 4. DECISION (@magpie, under CLAUDE.md §7): the inline carries 6 significant digits

`EEGDex.html` is 710,241 bytes today. The full-precision weights add 286,048 bytes to it, which is
40 %. At 6 significant digits they add 138,661 bytes, which is 20 %, and the largest posterior
difference is 6.764e-07 against a tolerance of 1e-4. That is a margin of 148.

- **Rejected: full precision.** It costs 147,387 more bytes for a difference that is 1e-7 wide. No
  reader surface shows a posterior to that depth.
- **Rejected: 5 significant digits.** It saves only 13,998 bytes more than 6, and it costs a factor
  of 10 in the difference, on a population that is synthetic and one seed wide.

A tool writes the committed file from the hand-off file, it rounds each weight, and it prints the
hash of both. So a second run gives the same bytes, and no hand edit ever touches a weight.

@kestrel may overrule this. The port then changes one constant in that tool.

## 5. The licence answer: nothing blocks the inline

Step 3 of #9676 asks for the licence table over all 14 training corpora before any weight enters a
bundle. `THIRD-PARTY.md` already carries all 14 fit names, over the 8 corpora they come from, with
the identifier, the version and the licence that this project read at the source on 2026-11-24
(board #8482). The net reads the same 14 names, so the table needs no new row.

What the table did NOT answer is the question the inline raises: does each licence permit the
redistribution of a MODEL fitted on the data? This brief's PR adds that answer to `THIRD-PARTY.md`,
from the three licence TEXTS read at their source on 2026-11-28, with the clause numbers:

- **CC0 1.0** (8 of the 14 names) waives the rights in §2 and puts no condition on a person who
  redistributes anything made from the work.
- **CC BY 4.0** (4 of the 14 names) permits Adapted Material in §2(a)(1)(B), and §3(a)(4) lets this
  project put Apache-2.0 on its own contributions. §3(a)(1) asks for the credit, a copyright notice,
  a notice of the licence, a notice of the warranty disclaimer, a link, and a statement of change.
- **ODC-By 1.0** (2 of the 14 names) makes a fitted model a Produced Work under §1.0. §4.3 frees a
  Produced Work from the database notices of §4.2 and asks for one notice of origin. §3.1 includes
  commercial use.

**No row is non-commercial, no row is share-alike, and no row asks for a signed agreement.** So no
licence of the 8 corpora blocks the inline, and the weights may enter a bundle.

## 6. FINDING: the bundle that inlines a model carries no notice today

The two attribution licences above ask for a notice that reaches the person who receives the model.
A `Foo.html` of this project is ONE file, and a reader keeps that file alone. `THIRD-PARTY.md` stays
in the repository, so it does not reach that reader.

`EEGDex.html` inlines `eeg-stage-model-base-2026-11-17.json` today, as a
`<script type="application/json" id="egBuiltinModel">` block. Measured on the built page of
`origin/main` at `1c9e6e7a2`: a search for `BOAS`, `ds005555`, `cEEGrid`, `iSLEEPS`, `ANPHY`,
`Haaglanden`, `CC BY`, `CC0` and `ODC` returns **9 counts of 0**, over the 9 terms. A search for
`ucddb` and for `capslpdb` returns 1 each, and both hits are the `fit.names` string of the model
file, which is an identifier and not a notice.

So the obligation is open for the model that ships now, and the net would widen it. The fix is one
reader-facing section in the EEGDex page, it answers for all three model files at once, and it is
item 7 of §7. I did not log this to `briefs/RESIDUE.md`: a RESIDUE-only PR is already in flight
fleet-wide, and this unit fixes the row rather than logs it.

## 7. The acceptance items

The six steps of @kestrel's #9676, and the seventh from §6. Items 1 and 2 landed in #6097; items
3, 4, 7 and 8 land in the PR that carries this edit; items 5 and 6 are the next unit.

- [x] **1 · The brief is the first diff.** This file, with the licence answer of §5 in
      `THIRD-PARTY.md`. No weight and no code in this PR.
- [x] **2 · The licence table covers all 14 names, and it answers the derived-model question.**
      §5 above. A licence that blocked the inline would stop the port here, and none does.
- [x] **3 · The build inlines the weights at author time, as a cited constant.** A
      `<script type="application/json" id="egBuiltinNet">` block beside `egBuiltinModel`, from
      `eeg-stage-net-p88-2026-11-28.json`. **No network, and no `.pt` read at runtime.** The file
      names its source by sha256 and its rounding by §4.
- [x] **4 · `eegdex-stage-net.js` evaluates the file,** under the rule of §3, and it refuses a file
      whose `schema` is not `tepna.stage-net/1`.
- [x] **5 · The net is a SWAPPABLE model beside the formula.** A reader gives another file of the
      same schema to the drop zone, and the node recognises it by its own `schema` field. The
      formula stays the default, and the net's switch starts OFF.
- [x] **6 · The deep score shows beside the stage.** The heart-signal rule stays out.
- [x] **7 · `EEGDex.html` carries the attribution notice of §6,** for all three model files, in a
      reader-facing section.
- [x] **8 · The known-answer fixture of board #9679 is a committed test vector.** 240 synthetic
      epochs, the tolerance 1e-4 absolute, asserted in `tests/dex-tests.js` against the inlined
      weights, so CI reproduces §3 and not only this brief.

## 8. The absence rule for the net

§∅ governs this node as it governs the formula, and the formula's rule of board #8487 applies
unchanged: an epoch that misses half or more of its inputs is `null` with a named reason, and a night
with no measured input at all names the night. The refusal runs AFTER the posterior, so the arithmetic
of §3 is untouched.

Two reasons the net does NOT inherit, and the port states them in its own words:
`no-stage-model` and `stage-model-refused` belong to the formula's evaluator. The net's refusals
carry their own names, because a borrowed reason tells a reader the wrong thing.

## 9. What stays out

- No lab figure, no lab path, and no comment that holds one. I read each comment of a hand-off file
  before I keep it (@kestrel, #8464 rule 4).
- No accuracy figure for this model, in a PR, a commit or a doc. The file carries no score, and
  board #9675 says none is to be read from the out-of-fold folder. Those numbers stay on the board.
- No third-party project name in code or tests. `THIRD-PARTY.md` is the one place a data set name
  appears, because a licence obligation asks for it. The in-bundle notice of item 7 is the second
  such place, for the same reason.
- No capture bytes. The vectors are synthetic, and the test stays synthetic.
- The 994 challenge posteriors. @kestrel holds that read, and it needs a pre-statement first.
- The beat-timing input that board #9675 recommends. It needs a second signal, and it is not this
  unit.

## 10. Open questions

- ~~**The per-night scaling of the 35 columns is BEFORE the fixture.**~~ ANSWERED, by reading the
  fit's own loader: that step IS the formula's `prepare`, operation for operation, and not a
  similar step. The loader reads 36 columns (the 35 of block `eeg`, then `time_of_night`), counts
  the absent share of those 36 as `miss`, sets one `present` flag from the whole night, fills every
  non-finite value with 0 and cuts to [-8, 8]. The net's tool sets no rank transform, so no other
  step runs. `eeg-stage-model-base-2026-11-17.json` states the same sequence in its own `prepare`
  field. The one step the net adds is the standardisation `(x - mu) / sd`, and those 76 numbers are
  in the model file. **So `eegdex-stage-net.js` CALLS `EEGSTAGE.prepare` rather than carrying a
  second copy**, and a test holds the raw-column path against the prepared path to the last bit.
  The PR body of item 4 records the reading.
- **Whether the net's switch and the formula's switch are one control or two.** ANSWERED (@magpie,
  item 5, under CLAUDE.md §7): **ONE control with TWO settings.** The premise of the question was
  wrong — the formula has no switch. The owner order of 2026-11-25 (board #8966) made the fitted
  model the one stage source and REMOVED `egFormulaOn`, so there was no second control to merge
  with, and the three settings I leaned to would have had nothing to put in the third. The control
  is `#egEngine`, it offers the formula and the net, and the formula is the `selected` option.
  A reader's dropped file is NOT a third setting: it wins for its own night as it always did, and
  `takeModel` MOVES the control to the dropped file's own schema, so the control never names an
  engine that did not score what is on screen.
  · Rejected: two controls. There is no first one.
  · Rejected: three settings (formula · net · the dropped file). "The dropped file" is reachable
    only once a file is in the drop, so it would be an unselectable setting most of the time and a
    self-selecting one the rest.

## 11. What items 5 and 6 settled, and what they deliberately left out

- **The dispatch reads the file, not the switch.** `EEGDSP.stageSeries` chooses the engine from the
  `schema` field inside the model file it was handed. `compute` still takes ONE model seam, so no
  caller can hand this node two models and leave it to pick. A schema this node does not evaluate
  refuses and names both schemas it does; it never falls through to one evaluator, because a net
  file read by the formula's evaluator refuses for the wrong reason.
- **The whole-night floor of the net is the formula's number and the net's own words.** A
  bidirectional net's reach IS the night rather than a stated count of epochs, so the port defends
  the 160-epoch floor this node already measured instead of minting a second one, and the refusal
  message names the net's two directions. The reason on the epoch is `stage-net-refused` and never
  the formula's `stage-model-refused` (§8).
- **The deep score is a property of a POSTERIOR and not of the net.** Both schemas publish
  `classes` and a per-epoch posterior, so the formula publishes a deep score too, and a reader who
  leaves the switch alone gains the number without changing model. The column index comes from the
  model file's own `classes` list: a model that names no deep class publishes `null` on every
  epoch rather than the posterior of whichever class sat at index 2.
- **It travels in the node export**, as a compatible addition to each `sleep.hypnogram[]` entry
  (§📦 minor). The shared allow-list passes the `sleep` block whole, so this needs no change to
  `export-schema.js`, which is a 9-of-9 spine module.
- **LEFT OUT: a figure of its own.** The deep score shows in the hypnogram column's hover, beside
  the class and the confidence, which is the one place the per-epoch stage itself is readable. A
  second strip or a night-level mean would be a new surfaced number, and it would need a registry
  row and an evidence badge that no blind read supports yet. The hover inherits the strip's grade
  and mints nothing.
- **LEFT OUT: any accuracy or agreement figure for either model.** §9 stands. The surface says the
  two models disagree on some epochs and that neither has been judged the better one.
