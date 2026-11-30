<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: added
brief: ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

ECGDex can now score a night with the fitted stage formula, behind a switch that is off.

The page carries one model file of the `tepna.stage-formula/1` schema. The card offers two
sources for a second stage read: `off`, which the markup marks `selected`, and the fitted
formula. The rule stager stays the default for every card and every export.

The node publishes the beat series the feature blocks need — beat time, corrected interval,
a usable flag and the R amplitude — as a read of the analysis it already runs. It builds a
chest effort series from the 3-axis accelerometer when the file carries one. A night without
that series still scores, because the fit held such nights too.

Every refusal names itself. An epoch is `null` with the reason `ecg-unmeasured` when half or
more of its 155 beat columns are unmeasured. A night with no beat block is `null` with the
reason `no-beat-block`. A two-pass model over a night shorter than 160 epochs refuses and
names the reach, which `stage-formula.js` holds as a property of the schema.

The accelerometer bins keep their absence. A bin with no sample is NaN, and the running means
of the effort series divide by the count they actually summed, so a window with nothing in it
answers NaN. The lab's own accumulator answers a finite value there, and the brief measures
the difference.

The page states its limits beside the strip, and it publishes no deep minute count and no deep
share. It also carries the attribution notice that the licences of the fitted data ask for.
