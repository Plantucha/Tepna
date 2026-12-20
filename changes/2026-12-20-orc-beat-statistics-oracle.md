---
bump: patch
type: added
brief: PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md
---

**A new tool compares the beat statistics of three apps with the published definitions.** `tools/oracle-beat-statistics.mjs` reads public beat annotations. It computes fragmentation and sample entropy from the text of the papers, and it fails if one figure differs in the last printed digit.
