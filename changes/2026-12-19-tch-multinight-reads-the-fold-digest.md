---
bump: patch
type: fixed
brief: FOLD-DIGEST-SCOPING-2026-12-02-BRIEF.md
---

`tools/tch-multinight.mjs` no longer says that nights of two code versions come from one version.

The tool sorted nights by one field of the PpgDex export, and that field dates only one code change. It now also reads the code digest in the `.trio-stamp` of each night. It reports nights with two digests as a mixed corpus, with the medians of each digest. A night with no readable digest is in a cohort of its own. The tool refuses to quote a median over a corpus with no readable digest.
