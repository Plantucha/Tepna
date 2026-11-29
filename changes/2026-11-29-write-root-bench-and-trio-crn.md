<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
brief: WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md
---

Two more tools now write the checkout they were run from, not the checkout they live in.

`defect-bench` writes `audits/DEFECT-BENCHMARK.json`. `trio-eligible-nights` writes
`analysis/tri_device_nights.json`. Other tools and `CLAUDE.md` read these two files.
Before this change, a run by absolute path from another worktree wrote into the
tool's own checkout, so the work unit lost the new file.

Each tool now resolves its write tree through `writeRootOrDie` at the write site. A
write from another checkout exits 2 and writes nothing. The two tools join the
adopted set in `tools/write-root-adoption.json`.
