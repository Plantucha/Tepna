<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
brief: none
---

Kill the eleven real surviving mutants of the 2026-11-29 `oxydex-dsp.js` sweep.

The sweep tested 60 of the file's 3,608 mutants. It killed 35 and 24 survived.
Eleven of the survivors change a measured value or a branch. No test saw any of them.

The eleven lines are source, and the source is correct. The gap is in the suite,
so this changeset adds one test group and no DSP change.

Each assertion pins one boundary at the value the source computes.
It puts the sample on the other side of the same boundary beside it.
A pair fails under the mutant, and a later edit cannot satisfy it by a band move.

Nine lines run through the loaded module. Two guards have no headless driver in
this suite, so the group reads their contract off the source text.

The new group makes `tests/dex-tests.js` larger than the 8 MiB file cap in `biome.json`.
Biome skips a file above the cap, and it still exits 0.
Therefore this changeset raises `files.maxSize` to 16 MiB.
Biome reads the file again, and it reads the new group for the first time.
