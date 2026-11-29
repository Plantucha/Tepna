---
bump: minor
type: added
brief: ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

`stage-formula.js` reads a model file of schema `tepna.stage-formula/1` and answers a posterior for
every 30 s epoch. The file holds the kinds and no coefficient, so a model fitted on another signal
is a new file and no new code. It reads the input blocks from the model file, and it holds one new
design kind.

`ecg-two-pass-f4-lab-2026-11-24.json` holds the fitted coefficients of the ECG line.
`tests/vectors/ecgdex-stage-model.json` pins the file's bytes, its shape and the node policy.

The new test group compares 1,920 posterior cells over three cases of the committed night: the
worst difference to the fit's own stored posterior is 4.998e-8 against a 1e-4 tolerance, and no
epoch of 480 takes another stage. The group also holds this file's `prepare`, `pfeat55` and
`softmax` against the EEG evaluator's own copies over 5,529 cells, where none differ.

A posterior is not a stage. An epoch refuses with a named reason when the beat block of that epoch
is half or more unmeasured, and a night with no beat block refuses throughout. An absent effort
block keeps the stages: reduced coverage annotates, and a discontinuity refuses.

This change wires nothing into ECGDex, and no surface changes. No bundle carries the new file, so
no `manifestHash` and no `computeHash` moves.
