<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
brief: WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md
---

Four tools now write the checkout they were run from, not the checkout they live in.

`brief-header-claims`, `paper-claim-markers` and `paper-reference-use` freeze a tracked
baseline under `--write-baseline`. `build-analysis` rebundles the analysis pages that
CI holds with `--check`. Before this change, a run by absolute path from another
worktree wrote into the tool's own checkout. The fix was lost, and a gate went red in a
tree that nobody was editing.

Each tool now resolves its write tree through `writeRootOrDie` at the write site. A
write from another checkout exits 2 and writes nothing. The read modes keep their reach.
The four tools join the adopted set in `tools/write-root-adoption.json`.
