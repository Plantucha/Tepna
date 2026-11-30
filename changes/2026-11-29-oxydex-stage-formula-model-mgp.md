---
bump: minor
type: added
brief: OXYDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

`oxy-two-pass-f4-dis-2026-11-24.json` holds the fitted coefficients of the oximetry stage formula:
four stages per 30 s epoch from SpO2 and pulse rate, over a whole night.
`tests/vectors/oxydex-stage-model.json` pins the file's bytes, its shape and the node policy, and
`tests/vectors/oxydex-stage-features.json` carries the seeded synthetic night, its 256 columns and
the fit's own stored posteriors.

**No engine code and no feature code.** `stage-formula.js` reads the input blocks from the model
file, so this file needs none, and `tools/stage-lab-core.mjs` already computes every column it
reads. The new test group measures both claims instead of stating them: 1,920 posterior cells over
three cases, worst difference 4.999e-8 against a 1e-4 tolerance and 0 epochs of 480 taking another
stage; and 40,960 feature cells, all of them identical to the columns main's own `nightFeatures`
answers over the regenerated night, with the generator proven against the vector's
`generator_check` first.

The node asks that function for a third block the model file never reads, and selects the model's
inputs by name. The group holds the 256 selected cells against the committed ones, so the selection
is known to be by name and not by index.

A posterior is not a stage. An epoch refuses with the reason `spo2-unmeasured` when half or more of
its 135 SpO2 columns are not measured, and a night without either required block refuses throughout
with its own reason — `no-spo2-block` or `no-pulse-block`. An oximeter writes both series, so a
night that lacks one is a broken file rather than reduced coverage.

`THIRD-PARTY.md` gains the section for the six corpora behind the coefficients, and the test group
requires every name in the file's own `fit.names` to reach a row that names its corpus.

This change wires nothing into OxyDex, and no surface changes. No bundle carries the new file, so
no `manifestHash` and no `computeHash` moves.
