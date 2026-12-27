---
bump: patch
type: added
nodes: [suite]
brief: DEX-STUDY-SERIES-2026-12-22-BRIEF.md
---

**A new tool can test the expected rMSSD for an age on an open set of healthy people.**

- `tools/starnout.mjs` is the read tool of the study Starnout. It compares the formula of ECGDex and
  PpgDex, and a published table by age, with the same persons.
- The text of the study has its time stamps. The tool holds the digest of that text and of eight code files.
  `--run` refuses when one of them differs. Nobody has opened a set with it.
- Its self-test uses made-up signals and made-up persons only.
- No page and no number of an app changes.
