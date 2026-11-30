<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: changed
brief: none
---

`prepare`, `pfeat55` and `softmax` existed in two files. `eegdex-stage-model.js` now calls the
node-agnostic engine in `stage-formula.js` and holds no copy of its own, so the two cannot drift
apart and move a scored hypnogram without moving a test. The EEG file keeps what is EEG: its four
design kinds, its 35 named inputs and its own refusal rule.

No EEG number moves. The committed EEG stage vectors hold every posterior byte for byte. The
delegating `prepare` also asserts that the engine's default block list is still the single block of
35 inputs that the EEG fit uses.
