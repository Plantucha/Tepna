---
bump: patch
type: changed
brief: none
---

A vm-realm harness for the cohort-pool pages, and two mutation-kill groups on it: `hrv-confound-analysis.js` (the AHI below 5 healthy reference, HF7) and `cgm-hrv-coupling-analysis.js` (a paired delta from an empty flat arm, CH1). Both survivors are from Shrike's `MUT-2026-12-01` pool sweep. Each group was proved red by a hand plant of the mutant. Tests only: `tests/dex-tests.js`, no source change. The harness runs a page's shipped text with its hook appended inside the IIFE, so the next pool pages can reuse it.
