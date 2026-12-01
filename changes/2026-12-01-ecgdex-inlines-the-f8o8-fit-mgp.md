---
bump: patch
type: changed
brief: ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

ECGDex now inlines the low-rank fit of 2026-11-29 as its built-in stage model.

The shell's `ecBuiltinModel` data block carried `ecg-two-pass-f4-lab-2026-11-24.json`. It now
carries `ecg-two-pass-f8o8-lab-2026-11-29.json`, whose first pass asks the engine for the kind
`lowrank-softmax`. `stage-formula.js` has held that kind since #6369, and nothing in the engine
changes here. The two files hold the same 357 input names in the same order, the same three input
blocks, the same four classes, the same five never-measured columns and the same two pass widths, so
`ecgdex-stage-features.js` and its 357-column parity vector stay as they are.

The stage switch stays OFF in the markup, and the rule stager stays the default.

`tests/vectors/ecgdex-stage-model.json` gains an `inlined` block that names the bundle and the file.
The wiring group reads the name from that block rather than from a literal of its own, so a later
swap must move the pin with the shell, and a shell that names a file no pin holds reds. The parity
group already scored both files against their own stored posteriors; it now calls them the earlier
fit and the inlined fit.

`THIRD-PARTY.md` answers for both committed files of this line. The attribution duty did not move:
the two files hold the same 13 `fit.names`, byte for byte, so the 12 corpora and the 4 licences the
page names are the same 12 and the same 4.
