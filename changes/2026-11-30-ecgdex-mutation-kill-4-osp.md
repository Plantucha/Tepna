<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
brief: none
---

Kill the four real surviving mutants of the 2026-11-29 `ecgdex-dsp.js` sweep.

Shrike planted sixteen mutants by hand at `baf0b8744`. Eleven died and five
survived. Four of the survivors change a value a consumer reads.

The four lines are source, and the source is correct. The gap is in the suite,
so this changeset adds one test group and no DSP change.

All four lines moved since that base. This changeset re-reads each one at the
current commit: 3116 is now 3349, 2931 is now 3164, 3097 is now 3330, and
10189 is now 10460.

Each kill leg pins the value the unmutated source computes. It carries a control
beside it, so a moved expectation cannot satisfy the mutant. A measured zero
proves the null is an absence and not a floor. A caller-stated rate proves the
nominal 130 Hz is not a clamp.

The fifth survivor is equivalent, and this changeset does not pin it. `clock.js`
writes a boolean beside every `ok: true`, and `analyze` accepts no injected axis,
so no input reaches one form of the gate without reaching the other.
