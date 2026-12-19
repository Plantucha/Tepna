---
bump: patch
type: fixed
brief: ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

The parity test of the ECGDex stage features holds all 357 columns again, cell for cell. For ten days it excused the effort columns. The test vector still held the old window rule, which filled an absent belt sample with a 0.

The vector now comes from the published fitting code with the new rule in it. That change is two lines, and the vector carries it in `source.fit_patch`. The port agrees on all 57,120 cells, and the worst relative difference is 4.965e-9.

The vector lost its field `expected`. It held the answers of two formula files that left the repository on 2026-12-10, and no test read it.

No feature, weight or stage changes. In `ecgdex-stage-features.js` only a comment moved.
