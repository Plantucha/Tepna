<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: added
brief: OXYDEX-STAGE-FORMULA-2026-11-29-BRIEF.md
---

OxyDex can read the fitted oximetry stage formula of `oxy-two-pass-f4-dis-2026-11-24.json`, behind a
switch whose `off` option the markup marks `selected`. A reader who loads the page and touches
nothing sees what they see today, and the fitted net the page can already load stays the default.

The formula scores four classes a 30 s epoch after the night is complete, from the SpO2 and pulse
series the node already builds. It selects the model's 256 columns BY NAME out of the 466 the node
computes, and the group holds all 160 epochs of the seeded night against the fit's own stored
stages: 160 of 160 agree, computed from the SERIES and not from the committed features.

The refusals are the ruled ones, read from `tests/vectors/oxydex-stage-model.json` and not retyped:
an epoch with half or more of its 135 `spo2.` columns unmeasured is `null` with reason
`spo2-unmeasured`, a night with no SpO2 block reads `no-spo2-block`, and a night with no pulse block
reads `no-pulse-block`. The order is part of the declaration, and the group pins it. A refused epoch
draws nothing on the strip.

The page publishes no deep minute count and no deep share, on any surface, and the card states the
limits in the words of the hand-off. `OxyDex.html` now carries the attribution notice of the six
corpora, grouped under their three licences, and `THIRD-PARTY.md` records that the notice is paid.
