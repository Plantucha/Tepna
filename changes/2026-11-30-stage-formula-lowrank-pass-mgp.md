---
bump: minor
type: added
brief: ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

`stage-formula.js` holds a second PASS kind, `lowrank-softmax`. A pass of that kind standardises its
own design columns (`mean`, `spread`, one value per column), then reads a rank-R quadratic term
beside the affine one: `logit[k] = z . W[:, k] + b[k] + sum over r of signs[r] * (z . V[k][r])^2`,
with `V` given as classes x rank x columns. The standardised `z` is derived inside the pass and
stays 64-bit; the design columns still round to 32-bit before they arrive. The `softmax` kind is
unchanged and carries none of the five new fields.

`ecg-two-pass-f8o8-lab-2026-11-29.json` holds the coefficients of the fit the heart line adopted on
2026-11-29, at rank 8 over the same 357 inputs, the same three input blocks and the same four
classes as the shipped file. `tests/vectors/ecgdex-stage-model.json` gains a `lowrank` block that
pins its bytes, its shape and the five widths of its first pass, and
`tests/vectors/ecgdex-stage-features.json` gains the posteriors this file stored for the same
committed night, under its own id.

The test group now scores BOTH pinned files over the same three cases, six cases in all and 3,840
posterior cells: the worst difference to a fit's own stored posterior is 4.998e-8 against the
hand-off's 1e-6 acceptance, and no epoch of 960 takes another stage. Six more legs hand the engine
one broken field of an otherwise correct file — a short `mean`, an absent `spread`, no `signs`, a
`rank` that disagrees with the signs, a `V` one class short, a `V` row one column short — and read
the throw by its message. Two anti-vacuity legs measure what the kind is worth: the same file read
as a plain `softmax` pass lands 5.701e-1 from the stored posterior, and the same file with every
sign flipped lands 6.909e-1, so neither the standardising step nor the signs can be ignored and
still pass.

This change wires nothing into ECGDex. No bundle inlines the new model file, so the shipped
posteriors do not move. The engine itself is inlined into `EEGDex.html`, `OxyDex.html` and
`ECGDex.html`, so the `manifestHash` and the `computeHash` of those three move and every
corpus-backed fixture of each owes re-verification in this diff.
