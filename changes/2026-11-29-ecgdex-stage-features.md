---
bump: minor
type: added
brief: ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

The feature blocks of the ECG stage formula, the first of its three parts. `ecgdex-stage-features.js`
takes the beat series ECGDex already computes and a chest effort series, and answers the 357 columns
per 30 s epoch that a separate model file's coefficients describe. It is a port of the code that fit
those coefficients, so the only thing that makes it correct is that it reproduces that code's own
numbers: the new parity group holds all 57,120 cells of a committed synthetic night, worst 4.965e-9
relative over the 55,506 finite cells and absent in exactly the 1,614 places the fit calls absent.
Five of the columns are never measured on purpose, because the fit's effort cache was built without
the beat series, and the group names that rather than computing a value the formula never saw.
This change wires nothing into ECGDex, and no surface changes: the rule stager stays the default.
